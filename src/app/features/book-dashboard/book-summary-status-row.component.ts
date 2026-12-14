import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, EventEmitter, Input, OnChanges, OnDestroy, Output, SimpleChanges } from '@angular/core';
import { Subject, Subscription } from 'rxjs';
import { CHAPTER_RECAP_RELATIONSHIP } from '../../core/models/analysis';
import { BookSummaryStatusDto } from '../../core/models/book-summary';
import { BookSummaryService } from '../../core/services/book-summary.service';
import {
  BookProfileContinuationService,
  ProfileContinuationOutcome,
  ProfileContinuationReason,
  ProfileContinuationState,
} from '../../core/services/book-profile-continuation.service';
import { AnalysisProgressService } from '../../core/services/analysis-progress.service';
import { JobRegistryService } from '../../core/services/job-registry.service';
import { formatRelativeTime } from '../../core/utils/relative-time';
import { BuildInputs, buildInputsFor, buildIsRefused } from '../../shared/stage-spine/stage-spine.model';

/**
 * Book-summary (briefs) status row and build orchestration on the book dashboard. It reads its own
 * status, drives the BUILDING/READY/STALE/NOT-BUILT state machine, owns the consent gate and runs the
 * progress poll. Keyed by (bookId, language): a change to either tears the build down and re-reads status.
 * Emits `summaryTerminal` on a terminal/error state or a no-op that confirms fresh briefs, so the host can
 * refresh the review row (briefs clear its "build summary first" gate and can mark a review stale).
 *
 * ONE ACTION, TWO PHASES. `BuildBookSummaryAsync` fills the structured chapter briefs and the book brief;
 * `BookProfile` (every card below this row) is a different artifact whose ONE writer in the API is the
 * profile build. So the action runs the briefs build first (real progress, freshest input), then the
 * profile refresh, under one building latch so the row never claims ready halfway. Phase 2 is owned by
 * {@link BookProfileContinuationService}, which every arrival path reaches, so the profile is still built
 * when no row watches the briefs terminal; this row arrives like any other caller and watches its state.
 */
@Component({
  selector: 'app-book-summary-status-row',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './book-summary-status-row.component.html',
  styleUrl: './book-status-row.scss',
})
export class BookSummaryStatusRowComponent implements OnChanges, OnDestroy {
  @Input() bookId: string | null = null;
  /** Book language (e.g. 'he', 'en'). Defaults to 'he'. Drives localization, [dir], and the status key. */
  @Input() bookLanguage: string | null = null;
  /**
   * How many chapters the book has, from the host's already-loaded chapter list: THE SAME NUMBER THE
   * STAGE SPINE DERIVES FROM, so this row cannot offer a build the spine above it shows as blocked by
   * Import. `null` means NOT KNOWN YET, never empty, the same contract the spine signals carry. Only an
   * explicit `0` disables anything.
   */
  @Input() chapterCount: number | null = null;
  /**
   * How many of those chapters carry any text, from the same host getter: the second half of the same
   * precondition (chapters created empty). Both counts go through {@link buildInputsFor}, the one
   * predicate the spine's own stages read. `null` means NOT KNOWN YET, never zero.
   */
  @Input() chaptersWithText: number | null = null;

  /** Fired when a summary build reaches a terminal/error state (or a no-op confirms a fresh summary). */
  @Output() summaryTerminal = new EventEmitter<void>();
  /**
   * Emits whether a summary build is in flight, whenever `bookSummaryBuilding` changes (start, reattach,
   * terminal/error). The dashboard reads it as stage 2's `summaryRunning`. It is not what keeps a build
   * visible after the dashboard unmounts: that comes from the job registry.
   *
   * The review row has no such output (the host reads 'building' off `reviewStateChange`). This one
   * exists because the host's summary-completion fan-out (`onSummaryBuildingChange` ->
   * `summaryDerivedRefresh`) needs a clean boolean edge.
   */
  @Output() buildingChange = new EventEmitter<boolean>();
  /**
   * The raw status DTO, every time it changes (including to null on a context reset). The stage spine
   * derives stage 2 from the WHOLE payload (`behind` with its magnitude `staleCount` and its reason
   * `summaryCoversBuiltChapters` / `builtWithDifferentModel`), which `bookSummaryState` and
   * `buildingChange` throw away. This row is the single fetcher, so the spine reads it here rather than
   * polling the same endpoint again.
   */
  @Output() statusChange = new EventEmitter<BookSummaryStatusDto | null>();
  /**
   * Whether this row's status READ has FAILED, as distinct from not having answered yet. {@link statusChange}
   * cannot carry this: a failed read leaves it `null`, which is also what a read still in flight looks like.
   * The dashboard's first-run orientation decision waits for BOTH book statuses, so without this a failed
   * read would leave it undecided for the life of the mount.
   *
   * `true` when a read errors, `false` on the way into every read (including the retry) and on every
   * (book, language) reset. It says nothing about what the status IS, only that this row cannot say.
   */
  @Output() statusUnreadable = new EventEmitter<boolean>();

  /** Backing field for {@link bookSummaryStatus}; mutated only via the setter so the change emits. */
  private _bookSummaryStatus: BookSummaryStatusDto | null = null;

  /** Latest book-summary status read for the current book (null while loading / no book). */
  get bookSummaryStatus(): BookSummaryStatusDto | null {
    return this._bookSummaryStatus;
  }
  set bookSummaryStatus(value: BookSummaryStatusDto | null) {
    if (this._bookSummaryStatus === value) return;
    this._bookSummaryStatus = value;
    this.publishStatus();
  }
  /** Backing field for {@link bookSummaryBuilding}; mutated only via the setter so the change emits. */
  private _bookSummaryBuilding = false;
  /**
   * True while a summary build job is in flight (drives the BUILDING state). Backed by a setter so every
   * transition emits {@link buildingChange} to the host — including the reattach-to-an-in-progress-job
   * path — without having to remember to emit at each of the many assignment sites.
   */
  get bookSummaryBuilding(): boolean {
    return this._bookSummaryBuilding;
  }
  set bookSummaryBuilding(value: boolean) {
    if (this._bookSummaryBuilding === value) return;
    this._bookSummaryBuilding = value;
    this.publishBuilding();
  }
  /** Live summary build progress 0..100 (null = indeterminate). */
  bookSummaryProgressPercent: number | null = null;
  /** Human-readable progress message from the summary build job. */
  bookSummaryProgressMessage = '';
  /** True while the book-summary consent prompt is open. */
  showBookSummaryConsent = false;

  /**
   * True while phase 2, the folded profile refresh, is in flight. The building latch stays raised across
   * it, so the row never reads ready while the profile cards below it are still being rebuilt. This flag
   * guards that: while it is set a status read does not lower the latch, and the continuation's settle
   * lowers it only when it is set. The template also reads it for the progress wording.
   */
  profilePhase = false;
  /**
   * The profile half of the folded build failed. Surfaced as its own line rather than swallowed: the
   * briefs may well have succeeded, so a single generic failure message would misreport which half died.
   */
  profilePhaseFailed = false;

  /**
   * The status GET failed, so this row knows nothing about the briefs. Rendered in place of the status
   * with a retry: this row is the dashboard's only path to the whole build, briefs AND book profile, so a
   * row that silently renders nothing is a book that cannot be built here until a reload. The same latch
   * is the host's signal through {@link statusUnreadable} (hence the setter), so the sentence this row
   * renders and the fact the host decides on cannot disagree.
   */
  get bookSummaryStatusError(): boolean {
    return this._bookSummaryStatusError;
  }
  set bookSummaryStatusError(value: boolean) {
    if (this._bookSummaryStatusError === value) return;
    this._bookSummaryStatusError = value;
    this.publishUnreadable();
  }
  /** Backing field for {@link bookSummaryStatusError}; mutated only via the setter so the change emits. */
  private _bookSummaryStatusError = false;

  /** Stops the active summary progress poll; nulled when no poll is running. */
  private bookSummaryProgressStop$: Subject<void> | null = null;
  /** Active summary-related subscriptions (build POST); cleared on context change / destroy. */
  private bookSummarySub: Subscription | null = null;
  /** The latest in-flight GET summary status fetch (cancels previous on overlap). */
  private bookSummaryStatusSub: Subscription | null = null;
  /** Loop guard for summary build: a jobId already driven to terminal here will not reattach. */
  private bookSummaryHandledTerminalJobId: string | null = null;
  /** This row's OWN pending arrival at the profile continuation; cleared on context change / destroy. */
  private profileRefreshSub: Subscription | null = null;
  /** Watch on the shared continuation's state for THIS book (covers refreshes this row did not start). */
  private profileStateSub: Subscription | null = null;

  constructor(
    private bookSummaryService: BookSummaryService,
    private profileContinuation: BookProfileContinuationService,
    private analysisProgressService: AnalysisProgressService,
    private jobRegistry: JobRegistryService,
    private cdr: ChangeDetectorRef
  ) {}

  /** Effective book language for summary calls (defaults to 'he'). */
  private get summaryLanguage(): string {
    return (this.bookLanguage?.trim()) || 'he';
  }

  ngOnChanges(changes: SimpleChanges): void {
    // This hook runs INSIDE the host's change-detection pass (see the publishing block below). The reset
    // is synchronous, so the row is empty the instant its context changes, but every @Output it moves is
    // published only once the pass is over.
    this.inHostChangeDetection = true;
    try {
      // The summary is keyed by (book, language); a change to EITHER invalidates the current build/poll.
      if (changes['bookId'] || changes['bookLanguage']) {
        // Dismiss any open consent for the PREVIOUS book/language so it cannot be confirmed into the new one.
        this.showBookSummaryConsent = false;
        if (this.bookId) {
          this.resetBookSummaryBuildState();
          this.watchProfileContinuation();
          this.loadBookSummaryStatus();
        } else {
          this.resetBookSummaryBuildState();
        }
      }
    } finally {
      this.inHostChangeDetection = false;
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.stopBookSummaryProgress();
    this.bookSummarySub?.unsubscribe();
    this.bookSummaryStatusSub?.unsubscribe();
    this.profileRefreshSub?.unsubscribe();
    this.profileStateSub?.unsubscribe();
    this.bookSummaryHandledTerminalJobId = null;
  }

  // Publishing to the host without writing its bindings mid-pass. `ngOnChanges` runs INSIDE the host's
  // change-detection pass, and the dashboard feeds the status and building outputs into `spineSignals`,
  // bound by `<app-stage-spine>` ABOVE this row and so already checked. A synchronous emit from the reset
  // is a write to an already-checked binding: the shape Angular raises NG0100 for (silent today only
  // because that binding is an object, which dev mode treats as equal; the first derived primitive throws).
  // So an emit from inside the hook is deferred to a microtask, which a fresh pass picks up. A deferred
  // publish is COALESCED and re-reads the CURRENT field, so a status that answers first supersedes it
  // instead of being clobbered by a stale null; `published*` hold what was last EMITTED, not assigned.

  /** True only while {@link ngOnChanges} is running, i.e. while we are inside the host's CD pass. */
  private inHostChangeDetection = false;
  /** The status value last EMITTED on {@link statusChange}. */
  private publishedStatus: BookSummaryStatusDto | null = null;
  /** True while one deferred status publish is queued. */
  private statusPublishQueued = false;
  /** The value last EMITTED on {@link buildingChange}. */
  private publishedBuilding = false;
  /** True while one deferred building publish is queued. */
  private buildingPublishQueued = false;
  /** The value last EMITTED on {@link statusUnreadable}. */
  private publishedUnreadable = false;
  /** True while one deferred unreadable publish is queued. */
  private unreadablePublishQueued = false;
  /** Set on destroy so a queued publish cannot emit out of a dead row. */
  private destroyed = false;

  /** Publish the current status to the host - now, or after the host's pass when called from within one. */
  private publishStatus(): void {
    if (this.inHostChangeDetection) {
      if (this.statusPublishQueued) return;
      this.statusPublishQueued = true;
      Promise.resolve().then(() => {
        this.statusPublishQueued = false;
        if (!this.destroyed) this.publishStatus();
      });
      return;
    }
    if (this.publishedStatus === this._bookSummaryStatus) return;
    this.publishedStatus = this._bookSummaryStatus;
    this.statusChange.emit(this._bookSummaryStatus);
  }

  /** Publish the current building flag to the host, under the same rule as {@link publishStatus}. */
  private publishBuilding(): void {
    if (this.inHostChangeDetection) {
      if (this.buildingPublishQueued) return;
      this.buildingPublishQueued = true;
      Promise.resolve().then(() => {
        this.buildingPublishQueued = false;
        if (!this.destroyed) this.publishBuilding();
      });
      return;
    }
    if (this.publishedBuilding === this._bookSummaryBuilding) return;
    this.publishedBuilding = this._bookSummaryBuilding;
    this.buildingChange.emit(this._bookSummaryBuilding);
  }

  /**
   * Publish the read-failed latch to the host, under the same rule as {@link publishStatus}.
   *
   * It needs the deferral for the same reason the other two do: the (book, language) reset in
   * `ngOnChanges` clears this latch, and that clear runs inside the host's change-detection pass.
   */
  private publishUnreadable(): void {
    if (this.inHostChangeDetection) {
      if (this.unreadablePublishQueued) return;
      this.unreadablePublishQueued = true;
      Promise.resolve().then(() => {
        this.unreadablePublishQueued = false;
        if (!this.destroyed) this.publishUnreadable();
      });
      return;
    }
    if (this.publishedUnreadable === this._bookSummaryStatusError) return;
    this.publishedUnreadable = this._bookSummaryStatusError;
    this.statusUnreadable.emit(this._bookSummaryStatusError);
  }

  /**
   * Fetch the current book-summary status for this book/language and update the row.
   *
   * Also the retry action behind {@link bookSummaryStatusError}: it clears the error latch on the way in,
   * so a retry that fails again re-raises it rather than leaving a stale one.
   */
  loadBookSummaryStatus(): void {
    this.bookSummaryStatusError = false;
    if (!this.bookId) {
      this.bookSummaryStatus = null;
      return;
    }
    const bookId = this.bookId;
    const lang = this.summaryLanguage;
    this.bookSummaryStatusSub?.unsubscribe();
    this.bookSummaryStatusSub = this.bookSummaryService.getBookSummaryStatus(bookId, lang).subscribe({
      next: (status) => {
        // Drop a stale response after the user switched books OR languages (summary is per (book, language)).
        if (this.bookId !== bookId || this.summaryLanguage !== lang) return;
        this.bookSummaryStatus = status;
        // `!profilePhase` is load-bearing: a status read that lands while the folded profile refresh is
        // still running must NOT lower the latch, or the row would claim ready while the profile cards
        // below it are mid-rebuild.
        if (status.ready && this.bookSummaryBuilding && !this.profilePhase && this.bookSummaryProgressPercent === 100) {
          this.bookSummaryBuilding = false;
        }
        // Reattach to an in-progress build (started in another tab/session).
        if (
          status.activeBuildJobId &&
          status.activeBuildJobId !== this.bookSummaryHandledTerminalJobId &&
          !this.bookSummaryBuilding &&
          !this.bookSummaryProgressStop$
        ) {
          this.bookSummaryBuilding = true;
          this.bookSummaryProgressPercent = null;
          this.bookSummaryProgressMessage = '';
          this.pollBookSummaryBuild(bookId, status.activeBuildJobId, lang);
        }
        this.cdr.detectChanges();
      },
      error: () => {
        // Drop a stale failure after the user switched books OR languages, exactly as the next handler does.
        if (this.bookId !== bookId || this.summaryLanguage !== lang) return;
        // The status stays null (this row must not describe briefs it could not read); the error and retry
        // render in its place. Setting the latch also publishes `statusUnreadable`, which is how the host
        // learns the read is over and failed rather than still running.
        this.bookSummaryStatusError = true;
        this.cdr.detectChanges();
      },
    });
  }

  /** Stop any active book-summary progress poll. */
  private stopBookSummaryProgress(): void {
    if (this.bookSummaryProgressStop$) {
      this.bookSummaryProgressStop$.next();
      this.bookSummaryProgressStop$.complete();
      this.bookSummaryProgressStop$ = null;
    }
  }

  /** Tear down any in-flight book-summary build/poll and reset its UI + loop guard. */
  private resetBookSummaryBuildState(): void {
    this.stopBookSummaryProgress();
    this.bookSummarySub?.unsubscribe();
    this.bookSummaryStatusSub?.unsubscribe();
    this.profileRefreshSub?.unsubscribe();
    this.bookSummaryBuilding = false;
    this.profilePhase = false;
    this.profilePhaseFailed = false;
    this.bookSummaryProgressPercent = null;
    this.bookSummaryProgressMessage = '';
    this.bookSummaryStatus = null;
    this.bookSummaryStatusError = false;
    this.bookSummaryHandledTerminalJobId = null;
  }

  // Phase 2 of the folded build is owned by BookProfileContinuationService; this row is one of its arrival
  // paths. It ARRIVES (`startProfilePhase`), reporting what happened rather than deciding what to do, and
  // it WATCHES (`watchProfileContinuation`), so a refresh any other arrival started still keeps this row
  // from reading READY while the profile cards below it are being rewritten.

  /** Follow the shared continuation for the CURRENT book; supersedes any previous book's watch. */
  private watchProfileContinuation(): void {
    this.profileStateSub?.unsubscribe();
    const bookId = this.bookId;
    if (!bookId) return;
    this.profileStateSub = this.profileContinuation.stateFor$(bookId).subscribe(state => {
      if (this.bookId !== bookId) return;
      this.applyProfileContinuationState(state);
    });
  }

  /**
   * Reflect the shared continuation's state on this row.
   *
   * Raising the build latch here is deliberate: the profile build IS part of the build this row names, so
   * a refresh running for this book must read as BUILDING wherever the ceremony is shown, whoever started
   * it. It also lets the dashboard's existing completion fan-out (the `buildingChange` false edge reloads
   * the profile card) fire for a continuation this row did not start.
   *
   * The latch cannot stick: every write is driven by the state stream, which always leaves `running`.
   */
  private applyProfileContinuationState(state: ProfileContinuationState): void {
    if (state === 'running') {
      this.profilePhase = true;
      this.profilePhaseFailed = false;
      this.bookSummaryBuilding = true;
    } else if (this.profilePhase) {
      this.profilePhase = false;
      this.profilePhaseFailed = state === 'failed';
      this.bookSummaryBuilding = false;
    }
    this.cdr.detectChanges();
  }

  /** Consent confirmed: start (or no-op) the book summary build, then the folded profile refresh. */
  onBuildBookSummary(): void {
    if (!this.bookId) return;
    if (this.bookSummaryBuilding) return;
    const bookId = this.bookId;
    const language = this.summaryLanguage;
    this.stopBookSummaryProgress();
    this.bookSummaryBuilding = true;
    this.profilePhase = false;
    this.profilePhaseFailed = false;
    this.bookSummaryProgressPercent = null;
    this.bookSummaryProgressMessage = '';
    this.bookSummaryHandledTerminalJobId = null;
    this.cdr.detectChanges();

    this.bookSummarySub?.unsubscribe();
    this.bookSummarySub = this.bookSummaryService.buildBookSummary(bookId, language).subscribe({
      next: (resp) => {
        // Drop a stale response after the user switched books OR languages (summary is per (book, language)).
        if (this.bookId !== bookId || this.summaryLanguage !== language) return;
        if (resp.noOp || !resp.jobId) {
          this.loadBookSummaryStatus();
          // An already-fresh summary (no-op) still means briefs are present: tell the host so the
          // book-review row clears its "build summary first" gate (and shows STALE if a review exists).
          this.summaryTerminal.emit();
          // A no-op says the BRIEFS are fresh, nothing about the profile (a separate artifact with its own
          // writer). The author asked for a build, so phase 2 still runs, as `user-requested` rather than
          // `briefs-already-fresh`: they confirmed a consent prompt that names the profile cards, and this
          // is the only way to rebuild a profile whose inputs did not change.
          this.startProfilePhase(bookId, language, 'user-requested', null);
          return;
        }
        this.pollBookSummaryBuild(bookId, resp.jobId, language);
      },
      error: () => {
        if (this.bookId !== bookId || this.summaryLanguage !== language) return;
        this.bookSummaryBuilding = false;
        this.profilePhase = false;
        this.bookSummaryProgressMessage = '';
        this.cdr.detectChanges();
      },
    });
  }

  /**
   * Phase 2: rebuild the `BookProfile` every card below this row renders from. This row does not OWN
   * that work: it reports an arrival to the shared continuation, which alone decides whether the refresh
   * is owed, and settles its own UI on the answer. `skipped` (the same completion already ran it) settles
   * like a success. Called ONLY after the briefs half reached a usable state (succeeded, or a no-op);
   * a failed or canceled briefs build never falls through into a second expensive run. The building latch
   * is lowered only when the whole folded action ends (by this method's subscriber on every outcome, or by
   * {@link applyProfileContinuationState} when the shared state leaves `running` first), so the host's
   * `buildingChange` false-edge fan-out fires once.
   */
  private startProfilePhase(
    bookId: string,
    language: string,
    reason: ProfileContinuationReason,
    briefsJobId: string | null,
  ): void {
    this.profilePhase = true;
    this.profilePhaseFailed = false;
    this.bookSummaryProgressPercent = null;
    this.cdr.detectChanges();
    this.profileRefreshSub?.unsubscribe();
    this.profileRefreshSub = this.profileContinuation
      .ensureAfterBriefs({ bookId, language, reason, briefsJobId })
      .subscribe((outcome: ProfileContinuationOutcome) => {
        if (this.bookId !== bookId || this.summaryLanguage !== language) return;
        this.profilePhase = false;
        this.profilePhaseFailed = outcome === 'failed';
        this.bookSummaryBuilding = false;
        this.cdr.detectChanges();
      });
  }

  /** Poll the book-summary build job and refresh status when it reaches a terminal state. */
  private pollBookSummaryBuild(bookId: string, jobId: string, lang: string): void {
    // Publish to the job registry, the one truth the editor (`activeJobs$`) and the Activity Center (`jobs$`)
    // read; this row still keeps its own state and poll below.
    // track() is idempotent per jobId, so the fresh-build and reattach paths both route through here.
    this.jobRegistry.track('summary', bookId, jobId);
    this.stopBookSummaryProgress();
    const stop$ = new Subject<void>();
    this.bookSummaryProgressStop$ = stop$;
    this.analysisProgressService.pollBookSummaryProgress(bookId, jobId, stop$).subscribe({
      next: (p) => {
        // Ignore a stale poll emit after the user switched books OR languages (summary is per (book, language)).
        if (this.bookId !== bookId || this.summaryLanguage !== lang) return;
        const status = (p.status ?? '').toLowerCase();
        this.bookSummaryProgressMessage = p.message ?? '';
        this.bookSummaryProgressPercent =
          status === 'succeeded'
            ? 100
            : (Number.isFinite(p.estimatedCompletionPercent)
                ? Math.max(0, Math.min(100, p.estimatedCompletionPercent))
                : this.bookSummaryProgressPercent);
        if (status === 'succeeded' || status === 'failed' || status === 'canceled') {
          this.stopBookSummaryProgress();
          this.bookSummaryHandledTerminalJobId = jobId;
          this.loadBookSummaryStatus();
          // A finished summary build makes briefs present (clearing the review row's "build summary first"
          // gate) and any existing review staleVsBriefs: tell the host so the review row reflects both.
          this.summaryTerminal.emit();
          if (status === 'succeeded') {
            // Phase 2 keeps the latch raised and lowers it when the profile refresh settles. The jobId goes
            // with the arrival so this report and the registry's own observation of the SAME terminal (which
            // covers every path where this row is not mounted) collapse to one refresh.
            this.startProfilePhase(bookId, lang, 'briefs-succeeded', jobId);
          } else {
            this.bookSummaryBuilding = false;
            this.profilePhase = false;
          }
        }
        this.cdr.detectChanges();
      },
      error: () => {
        if (this.bookId !== bookId || this.summaryLanguage !== lang) return;
        this.bookSummaryBuilding = false;
        this.profilePhase = false;
        this.stopBookSummaryProgress();
        this.bookSummaryHandledTerminalJobId = jobId;
        this.loadBookSummaryStatus();
        // The poll errored: still tell the host to re-read review status (the summary may have completed
        // before the poll dropped) so a stuck "build summary first" gate is not left behind.
        this.summaryTerminal.emit();
        this.cdr.detectChanges();
      },
    });
  }

  /** 'en' when the book language is English, 'he' otherwise (default). The single language decision
   *  that both the rendering direction and the recap-language pick read from, so neither can drift
   *  from `summaryLanguage` on its own. */
  private get summaryLangKey(): 'he' | 'en' {
    return this.summaryLanguage.toLowerCase().startsWith('en') ? 'en' : 'he';
  }

  /** 'rtl' for Hebrew (default), 'ltr' for English. Drives [dir] on the summary status row. */
  get bookSummaryDir(): 'rtl' | 'ltr' {
    return this.summaryLangKey === 'en' ? 'ltr' : 'rtl';
  }

  /**
   * The briefs-side half of the chapter-recap relationship statement, in the book's language. NOT in this
   * component's label map: the other half renders on the chapter analysis Run tab, and a second copy here
   * is how the two ends come to disagree about which pass feeds which build.
   */
  get chapterRecapNote(): string {
    return CHAPTER_RECAP_RELATIONSHIP.briefs[this.summaryLangKey];
  }

  /**
   * Derived state for the book-summary status row. BUILDING is client-tracked (bookSummaryBuilding)
   * so it wins over the snapshot read while a job is in flight.
   */
  get bookSummaryState(): 'building' | 'not-built' | 'ready' | 'stale' | 'unknown' {
    if (this.bookSummaryBuilding) return 'building';
    const s = this.bookSummaryStatus;
    if (!s) return 'unknown';
    if (s.hasSummary && (s.staleCount > 0 || s.builtWithDifferentModel)) return 'stale';
    if (s.ready) return 'ready';
    if (!s.hasSummary && s.builtChapters === 0) return 'not-built';
    return s.hasSummary ? 'ready' : 'not-built';
  }

  /**
   * What this build would have to read, from the shared spine predicate. One authority for the spine's
   * stages and this row, so the two cannot state opposite things about the same book on one screen.
   */
  get buildInputs(): BuildInputs {
    return buildInputsFor(this.chapterCount, this.chaptersWithText);
  }

  /**
   * This build has nothing to read (no chapters, or no chapter carries a word), so every action on this
   * row is refused with its reason stated beside it. DISABLED WITH THE REASON, NOT HIDDEN: a build that
   * vanishes teaches the author nothing. Named for Import because Import is the prerequisite both refusals
   * name and offer. An unarrived count never refuses: {@link buildInputsFor} answers `unknown` for a null
   * `chapterCount`, and for a null `chaptersWithText` unless `chapterCount` is an arrived 0, and
   * {@link buildIsRefused} is false for `unknown`.
   */
  get blockedByImport(): boolean {
    return buildIsRefused(this.buildInputs);
  }

  /**
   * The sentence beside the disabled action. Two refusals, two different truths: a book with no chapters
   * needs one, and a book whose chapters are all empty needs words in them. Telling the second author to
   * "add a chapter" would be advice they have already followed, which is how a correct refusal still reads
   * as the app being wrong.
   */
  get blockedReason(): string {
    return this.bookSummaryLabel(this.buildInputs === 'no-text' ? 'needsText' : 'needsImport');
  }

  /**
   * Render the status-read failure IN PLACE OF the status, and only there: it stands in for a status this
   * row does not have, so it belongs only where there is nothing else to say. Every other state (a profile
   * continuation running, say) has its own line, and showing both side by side reads as a contradiction.
   */
  get showStatusReadError(): boolean {
    return this.bookSummaryStatusError && this.bookSummaryState === 'unknown';
  }

  /** True when a summary exists but was built with a different model (drives the cross-model warning). */
  get bookSummaryBuiltWithDifferentModel(): boolean {
    return !!this.bookSummaryStatus?.builtWithDifferentModel;
  }

  /** Coverage string "N/N" from the status read. */
  get bookSummaryCoverage(): string {
    const s = this.bookSummaryStatus;
    if (!s) return '';
    return `${s.builtChapters}/${s.totalChapters}`;
  }

  /** Localized, timezone-aware "updated <relative time>" for the last build. Empty when never built. */
  get bookSummaryUpdatedRelative(): string {
    const s = this.bookSummaryStatus;
    if (!s?.lastUpdatedAt) return '';
    const lang = this.summaryLanguage.toLowerCase().startsWith('en') ? 'en' : 'he';
    return formatRelativeTime(s.lastUpdatedAt, lang);
  }

  /** Localized labels for the book-summary status row. he default, en when book language is English. */
  bookSummaryLabel(key: string): string {
    const lang = this.summaryLanguage.toLowerCase().startsWith('en') ? 'en' : 'he';
    const he: Record<string, string> = {
      title: 'תקצירי ספר',
      notBuilt: 'טרם נבנה',
      // GERUND, not imperative (the button-voice rule in `src/docs/HEBREW_NATIVE_REVIEW.md`), matching
      // the style-baseline row's בנייה / בנייה מחדש / רענון and the spine's own בניית… / בנייה מחדש של… forms.
      // The "building" copy uses the app's ellipsis character, not three ASCII dots.
      buildNow: 'בנייה',
      building: 'בונה תקצירים…',
      refresh: 'רענון',
      rebuild: 'בנייה מחדש',
      coverage: 'כיסוי',
      updated: 'עודכן',
      stalePrefix: 'פרקים שהשתנו:',
      consentTitle: 'בניית תקצירי ספר',
      consentBody: 'פעולה זו תנתח את פרקי הספר כדי לבנות תקציר לכל פרק, תקציר ברמת הספר, ואת כרטיסי הפרופיל שבהמשך הדף (סקירה, תקציר, דמויות ומבנה עלילה).',
      confirm: 'אישור',
      cancel: 'ביטול',
      // No model, provider or version identity may reach a client surface, so this says that the
      // configuration differs and not what differs, as the spine's `configuration-changed` sentence does.
      // book-dashboard-status-row-label-consistency.spec.ts pins, on all three rows, that it names no model
      // and says the configuration differs.
      crossModelWarning: 'התקצירים נבנו בהגדרה שונה מזו הפעילה כעת. רעננו אותם לקבלת תוצאות מדויקות.',
      // Q4-A: the folded whole-book build. DRAFT Hebrew - w8 native sweep.
      builds: 'הבנייה הזו מייצרת תקציר לכל פרק, תקציר ברמת הספר, ואת כרטיסי הפרופיל שבהמשך הדף.',
      // The app's ellipsis character, not three ASCII dots (same normalization as `building` above).
      buildingProfile: 'בונה את פרופיל הספר…',
      profileFailed: 'התקצירים נבנו, אך בניית פרופיל הספר נכשלה. אפשר לנסות שוב.',
      // The blocked-by-import reason, said in the same words the spine's blocked row uses. DRAFT Hebrew.
      needsImport: 'אין עדיין פרקים בספר. צריך קודם להעלות כתב יד או להוסיף פרק.',
      // final-r02: the SECOND refusal - the chapters are there, the words are not. DRAFT Hebrew.
      needsText: 'הפרקים בספר עדיין ריקים. צריך קודם לכתוב בהם או להעלות כתב יד.',
      // c04: the status read failed. DRAFT Hebrew - w8 native sweep.
      statusError: 'לא הצלחנו לקרוא את מצב תקצירי הספר.',
      retry: 'נסו שוב',
    };
    const en: Record<string, string> = {
      title: 'Book briefs',
      notBuilt: 'Not built',
      buildNow: 'Build now',
      building: 'Building briefs...',
      refresh: 'Refresh',
      rebuild: 'Rebuild',
      coverage: 'Coverage',
      updated: 'Updated',
      stalePrefix: 'Chapters changed:',
      consentTitle: 'Build book briefs',
      consentBody: 'This will analyze the book chapters to build a brief for each chapter, one book-level brief, and the profile cards further down this page (overview, synopsis, characters and plot structure).',
      confirm: 'Confirm',
      cancel: 'Cancel',
      crossModelWarning: 'The briefs were built under a different configuration than the one now active. Refresh them for accurate results.',
      builds: 'This build produces a brief for each chapter, one book-level brief, and the profile cards further down this page.',
      buildingProfile: 'Building the book profile...',
      profileFailed: 'The briefs were built, but the book profile build failed. You can run it again.',
      needsImport: 'This book has no chapters yet. Import a manuscript or add a chapter first.',
      needsText: 'The chapters in this book are still empty. Write in them or import a manuscript first.',
      statusError: 'We could not read the book briefs status.',
      retry: 'Try again',
    };
    const map = lang === 'he' ? he : en;
    return map[key] ?? key;
  }

  /**
   * Build estimate sentence for the consent prompt, e.g. "~3 chapters, ~2 min". Hebrew gives both counts
   * a singular form; English only the chapters (minutes are always "min").
   *
   * The chapter figure is the smaller of the server's `chaptersToBuild` and `chaptersWithText`: the server
   * counts an EMPTY chapter as needing a brief forever, though `ChapterBriefService.LoadOrBuildChapterBriefAsync`
   * never builds one from blank text. A null `chaptersWithText` (not known) leaves the server's figure.
   * Zero chapters means zero minutes (an already-fresh rebuild is a server no-op); the one-minute floor only
   * keeps a real small build from rounding to "~0 min". The seconds stay as the server computed them, a
   * conservative estimate under a `~`: re-deriving them here would copy the server's formula.
   */
  get bookSummaryConsentEstimate(): string {
    const s = this.bookSummaryStatus;
    if (!s) return '';
    const lang = this.summaryLanguage.toLowerCase().startsWith('en') ? 'en' : 'he';
    const chapters = this.chaptersWithText === null
      ? s.chaptersToBuild
      : Math.min(s.chaptersToBuild, this.chaptersWithText);
    const minutes = chapters > 0 ? Math.max(1, Math.ceil((s.estimatedSeconds || 0) / 60)) : 0;
    let phrase: string;
    if (lang === 'he') {
      const chapterWord = chapters === 1 ? 'פרק' : 'פרקים';
      const minuteWord = minutes === 1 ? 'דקה' : 'דקות';
      phrase = `~${chapters} ${chapterWord}, ~${minutes} ${minuteWord}`;
    } else {
      const chapterWord = chapters === 1 ? 'chapter' : 'chapters';
      phrase = `~${chapters} ${chapterWord}, ~${minutes} min`;
    }
    if (s.estimatedUsd != null) {
      phrase += `, ~$${this.formatUsd(s.estimatedUsd)}`;
    }
    return phrase;
  }

  private formatUsd(usd: number): string {
    if (!Number.isFinite(usd)) return '0';
    return usd < 1 ? usd.toFixed(2) : usd.toFixed(2).replace(/\.00$/, '');
  }

  openBookSummaryConsent(): void {
    // The disabled attribute is the user-facing guard; this repeats the refusal where the build starts, so
    // a keyboard or programmatic path cannot open a consent prompt for a book with no chapters, or whose
    // chapters are all empty.
    if (this.blockedByImport) return;
    this.showBookSummaryConsent = true;
  }

  cancelBookSummaryConsent(): void {
    this.showBookSummaryConsent = false;
  }

  /** Confirm book-summary consent -> close the prompt and start the build (no-op while building). */
  confirmBookSummaryBuild(): void {
    this.showBookSummaryConsent = false;
    if (this.bookSummaryBuilding) return;
    this.onBuildBookSummary();
  }
}
