import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, EventEmitter, Input, OnChanges, OnDestroy, Output, SimpleChanges } from '@angular/core';
import { Subject, Subscription } from 'rxjs';
import { BookReviewStatusDto } from '../../core/models/book-review';
import { BookReviewService } from '../../core/services/book-review.service';
import { JobRegistryService } from '../../core/services/job-registry.service';
import { formatRelativeTime } from '../../core/utils/relative-time';
import { TierToggleComponent } from '../../shared/tier-toggle/tier-toggle.component';
import { BuildInputs, buildInputsFor, buildIsRefused } from '../../shared/stage-spine/stage-spine.model';

/** Derived review state for the whole-book developmental review. Single source of truth shared by the
 *  status row (@Output) and the dashboard host (field + handler types). */
export type BookReviewState = 'building' | 'not-built' | 'ready' | 'stale' | 'needs-summary' | 'unknown';

/**
 * Whole-book developmental review status row and build orchestration on the book dashboard. It reads
 * its own status, drives the BUILDING/READY/STALE/NOT-BUILT/NEEDS-SUMMARY state machine, owns the consent
 * gate and the build-outcome banner (failed/degraded), and runs the progress poll. Keyed by (bookId,
 * language): a change to either tears the build down and re-reads status.
 *
 * `loadBookReviewStatus()` is public so the host can refresh this row after a sibling book-summary build
 * finishes (a finished summary clears the review's "build summary first" gate and may mark it stale).
 */
@Component({
  selector: 'app-book-review-status-row',
  standalone: true,
  imports: [CommonModule, TierToggleComponent],
  templateUrl: './book-review-status-row.component.html',
  styleUrl: './book-status-row.scss',
})
export class BookReviewStatusRowComponent implements OnChanges, OnDestroy {
  @Input() bookId: string | null = null;
  /** Book language (e.g. 'he', 'en'). Defaults to 'he'. Drives localization, [dir], and the status key. */
  @Input() bookLanguage: string | null = null;
  /**
   * How many chapters the book has, from the host's already-loaded chapter list. With ZERO chapters the
   * briefs row is refused too, so the gate names the import instead of the briefs: the one action
   * actually available. `null` means NOT KNOWN YET, never empty. Only an explicit `0` changes anything.
   */
  @Input() chapterCount: number | null = null;
  /**
   * How many of those chapters carry any text, from the same host getter: the same gate for a book whose
   * chapters are all empty. Both counts go through {@link buildInputsFor}, the predicate the spine's own
   * stages read. `null` means NOT KNOWN YET, never zero.
   */
  @Input() chaptersWithText: number | null = null;

  /**
   * Emits the current derived review state on every successful status read: the host uses it
   * to decide whether to mount the scorecard/ledger (READY/STALE) and to re-read findings after a build
   * terminal. Emitting on each status response - not only on build terminals - keeps the host in sync with
   * an in-progress build started in another tab/session as well.
   */
  @Output() reviewStateChange = new EventEmitter<BookReviewState>();

  /**
   * The tier toggle hosted on this row committed a tier change. PURE PASS-THROUGH: this row does NOT
   * re-read its own status here. A tier change moves the ACTIVE MODEL, which `builtWithDifferentModel` is
   * computed against on both the review and the summary status, so both rows go stale together; the
   * dashboard owns that fan-out, giving both tier toggles on the page ONE dispatch point instead of a
   * duplicate or partial refresh.
   */
  @Output() tierChanged = new EventEmitter<void>();

  /**
   * The raw status DTO, every time it changes (including to null on a context reset). The stage spine
   * derives stage 3 from the WHOLE payload (`blocked` from `hasBriefs`, `behind` from `staleVsBriefs` /
   * `builtWithDifferentModel`, progress from `resolvedFindingCount` over `findingCount`), which the coarse
   * {@link BookReviewState} collapses. This row is the single fetcher, so the spine reads it here rather
   * than polling the same endpoint again.
   */
  @Output() statusChange = new EventEmitter<BookReviewStatusDto | null>();

  /**
   * Whether this row's status READ has FAILED, as distinct from not having answered yet. Neither
   * {@link statusChange} nor {@link reviewStateChange} can carry this: on the failure path this row emits
   * neither, which is what a read still in flight looks like. The dashboard's first-run orientation
   * decision waits for BOTH book statuses, so without this a failed read would leave it undecided.
   *
   * `true` when a read errors, `false` on the way into every read and on every (book, language) reset.
   * It says nothing about what the review IS, only that this row cannot say.
   */
  @Output() statusUnreadable = new EventEmitter<boolean>();

  /** Backing field for {@link bookReviewStatus}; mutated only via the setter so the change emits. */
  private _bookReviewStatus: BookReviewStatusDto | null = null;

  /** Latest book-review status read for the current book (null while loading / no book). */
  get bookReviewStatus(): BookReviewStatusDto | null {
    return this._bookReviewStatus;
  }
  set bookReviewStatus(value: BookReviewStatusDto | null) {
    if (this._bookReviewStatus === value) return;
    this._bookReviewStatus = value;
    this.publishStatus();
  }
  /** True while a review build job is in flight (drives the BUILDING state). */
  bookReviewBuilding = false;
  /** Live review build progress 0..100 (null = indeterminate). */
  bookReviewProgressPercent: number | null = null;
  /** Human-readable progress message from the review build job. */
  bookReviewProgressMessage = '';
  /**
   * Outcome of the LAST finished review build: 'failed' (all dimensions failed -> no findings),
   * 'degraded' (succeeded but some dimensions failed), else null. Surfaced in the banner so a total
   * failure does not read as a silent green finish. Reset when a new build starts.
   */
  bookReviewBuildOutcome: 'failed' | 'degraded' | null = null;
  /** The terminal build message text accompanying the outcome. May be English; the banner localizes separately. */
  bookReviewBuildOutcomeMessage = '';
  /**
   * Finding count for the degraded banner, sourced from the POST-build status refresh (NOT the pre-build
   * snapshot). Null until that refresh returns — and stays null if it fails — so the banner never shows a
   * stale/wrong total. Reset whenever the outcome is (re)set.
   */
  bookReviewBuildOutcomeCount: number | null = null;
  /** True while the book-review consent prompt is open. */
  showBookReviewConsent = false;

  // Build-shape captured from the progress terminal payload. The status probe reports it as 0/false and
  // loadBookReviewStatus() (run at every terminal) replaces bookReviewStatus with that probe, so these
  // fields carry it past the refresh. Null = no live build this session for the current book (the getters
  // then fall back to bookReviewStatus, i.e. hidden). Cleared on a context change.
  /** Window count from the last live build terminal; null until a build completes this session. */
  bookReviewBuildWindowCount: number | null = null;
  /** Whether the continuity reduce pass ran in the last live build; null until a build completes this session. */
  bookReviewBuildRanContinuityReduce: boolean | null = null;
  /** Failed-window count from the last live build terminal; null until a build completes this session. */
  bookReviewBuildFailedWindows: number | null = null;

  /**
   * True after a review build TERMINAL until the NEXT successful status response reconciles the banner.
   * Carried as state (not a per-call flag) so the intent survives an overlapping refresh canceling the
   * terminal's own fetch. Consumed by the reconciling response; cleared on a new build / context change.
   */
  private bookReviewPendingPostBuildReconcile = false;
  /** Stops the active review progress poll; nulled when no poll is running. */
  private bookReviewProgressStop$: Subject<void> | null = null;
  /** Active review-related subscriptions (build POST); cleared on context change / destroy. */
  private bookReviewSub: Subscription | null = null;
  /** The latest in-flight GET review status fetch (cancels previous on overlap). */
  private bookReviewStatusSub: Subscription | null = null;
  /** Loop guard for review build: a jobId already driven to terminal here will not reattach. */
  private bookReviewHandledTerminalJobId: string | null = null;

  /**
   * The build job id whose terminal THIS row has already handled, or null. The dashboard also watches the
   * build in the job registry (so a terminal reached while this row is unmounted still refreshes the
   * ledger) and skips on this id, since a mounted row's poll has already re-read the status. An id, not a
   * boolean: "this row has handled A build" would suppress the refresh for the NEXT one. Cleared on
   * destroy and at the start of every new build.
   */
  get handledTerminalJobId(): string | null {
    return this.bookReviewHandledTerminalJobId;
  }

  constructor(
    private bookReviewService: BookReviewService,
    private jobRegistry: JobRegistryService,
    private cdr: ChangeDetectorRef
  ) {}

  /** Effective book language for review calls (defaults to 'he'). */
  private get reviewLanguage(): string {
    return (this.bookLanguage?.trim()) || 'he';
  }

  ngOnChanges(changes: SimpleChanges): void {
    // This hook runs INSIDE the host's change-detection pass (see the publishing block below). The reset
    // is synchronous, so the row is empty the instant its context changes, but the status it publishes to
    // the host goes out only once the pass is over.
    this.inHostChangeDetection = true;
    try {
      // The review is keyed by (book, language); a change to EITHER invalidates the current build/poll.
      if (changes['bookId'] || changes['bookLanguage']) {
        // Dismiss any open consent for the PREVIOUS book/language so it cannot be confirmed into the new one.
        this.showBookReviewConsent = false;
        this.resetBookReviewBuildState();
        if (this.bookId) {
          this.loadBookReviewStatus();
        }
      }
    } finally {
      this.inHostChangeDetection = false;
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.stopBookReviewProgress();
    this.bookReviewSub?.unsubscribe();
    this.bookReviewStatusSub?.unsubscribe();
    this.bookReviewHandledTerminalJobId = null;
  }

  // Publishing to the host without writing its bindings mid-pass. `ngOnChanges` runs INSIDE the host's
  // change-detection pass, and the dashboard feeds {@link statusChange} into `spineSignals`, bound by
  // `<app-stage-spine>` ABOVE this row and so already checked. A synchronous emit from the context reset
  // is a write to an already-checked binding: the shape Angular raises NG0100 for (silent today only
  // because that binding is an object, which dev mode treats as equal; the first derived primitive throws).
  // So an emit from inside the hook is deferred to a microtask, which a fresh pass picks up. A deferred
  // publish is COALESCED and re-reads the CURRENT status, so a status that answers first supersedes it
  // instead of being clobbered by a stale null.

  /** True only while {@link ngOnChanges} is running, i.e. while we are inside the host's CD pass. */
  private inHostChangeDetection = false;
  /** The status value last EMITTED on {@link statusChange}. */
  private publishedStatus: BookReviewStatusDto | null = null;
  /** True while one deferred status publish is queued. */
  private statusPublishQueued = false;
  /** The value last EMITTED on {@link statusUnreadable}. */
  private publishedUnreadable = false;
  /** True while one deferred unreadable publish is queued. */
  private unreadablePublishQueued = false;
  /**
   * Backing field for {@link statusUnreadable}. PRIVATE because this row renders nothing for it: a failed
   * review status read is silent on screen, and this latch only carries the fact to the host.
   */
  private _statusUnreadable = false;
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
    if (this.publishedStatus === this._bookReviewStatus) return;
    this.publishedStatus = this._bookReviewStatus;
    this.statusChange.emit(this._bookReviewStatus);
  }

  /**
   * Set the read-failed latch and publish it to the host, under the same rule as {@link publishStatus}.
   *
   * It needs the deferral for the same reason the status does: the (book, language) reset in
   * `ngOnChanges` clears this latch, and that clear runs inside the host's change-detection pass.
   */
  private setStatusUnreadable(value: boolean): void {
    this._statusUnreadable = value;
    this.publishUnreadable();
  }

  /** Publish {@link _statusUnreadable}, deferring out of the host's pass and de-duplicating on what was
   *  last EMITTED, exactly as {@link publishStatus} does. */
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
    if (this.publishedUnreadable === this._statusUnreadable) return;
    this.publishedUnreadable = this._statusUnreadable;
    this.statusUnreadable.emit(this._statusUnreadable);
  }

  /**
   * Fetch the current book-review status for this book/language and update the row.
   *
   * The build-outcome banner reconcile (clearing a stale 'failed', filling the degraded count) runs on
   * the FIRST successful response after a build terminal — gated on the persistent
   * bookReviewPendingPostBuildReconcile flag, NOT on which call issued the fetch — so whichever response
   * arrives first does the reconcile even if an overlapping ordinary refresh cancels the terminal's fetch.
   */
  loadBookReviewStatus(): void {
    // Cleared on the way IN, so a retry that fails again re-raises it rather than leaving a stale one, and
    // the host goes back to "not known yet" while the read runs.
    this.setStatusUnreadable(false);
    if (!this.bookId) {
      this.bookReviewStatus = null;
      return;
    }
    const bookId = this.bookId;
    const lang = this.reviewLanguage;
    this.bookReviewStatusSub?.unsubscribe();
    this.bookReviewStatusSub = this.bookReviewService.getReviewStatus(bookId, lang).subscribe({
      next: (status) => {
        if (this.bookId !== bookId || this.reviewLanguage !== lang) return;
        this.bookReviewStatus = status;
        // Post-build reconcile: run ONCE on the first status response after a build terminal, then consume
        // the flag so later ordinary refreshes leave the banner untouched.
        if (this.bookReviewPendingPostBuildReconcile) {
          this.bookReviewPendingPostBuildReconcile = false;
          // Clear a STALE 'failed' banner when this post-build response shows a usable (ready) review: the
          // build actually succeeded server-side even though the progress poll errored. A failed-START
          // banner never sets the flag, so it is never cleared here.
          if (this.bookReviewBuildOutcome === 'failed' && status.ready) {
            this.bookReviewBuildOutcome = null;
            this.bookReviewBuildOutcomeMessage = '';
            this.bookReviewBuildOutcomeCount = null;
          }
          // Fill the degraded banner count from this post-build response (the just-built total).
          if (this.bookReviewBuildOutcome === 'degraded') {
            this.bookReviewBuildOutcomeCount = status.findingCount;
          }
        }
        if (status.ready && this.bookReviewBuilding && this.bookReviewProgressPercent === 100) {
          this.bookReviewBuilding = false;
        }
        // Reattach to an in-progress build (started in another tab/session).
        if (
          status.activeBuildJobId &&
          status.activeBuildJobId !== this.bookReviewHandledTerminalJobId &&
          !this.bookReviewBuilding &&
          !this.bookReviewProgressStop$
        ) {
          this.bookReviewBuilding = true;
          this.bookReviewProgressPercent = null;
          this.bookReviewProgressMessage = '';
          this.pollBookReviewBuild(bookId, status.activeBuildJobId, lang);
        }
        // Tell the host the current derived state so it can mount/refresh the scorecard and ledger.
        this.reviewStateChange.emit(this.bookReviewState);
        this.cdr.detectChanges();
      },
      error: () => {
        // Drop a stale failure after the user switched books OR languages, as the next handler does.
        if (this.bookId !== bookId || this.reviewLanguage !== lang) return;
        // Leave the current status alone (this row must not describe a review it could not read) and keep
        // hiding the row, but TELL THE HOST the read is over and failed. Without that the host cannot tell
        // this from a read still in flight, and its first-run orientation decision waits forever.
        this.setStatusUnreadable(true);
      },
    });
  }

  /** Stop any active book-review progress poll. */
  private stopBookReviewProgress(): void {
    if (this.bookReviewProgressStop$) {
      this.bookReviewProgressStop$.next();
      this.bookReviewProgressStop$.complete();
      this.bookReviewProgressStop$ = null;
    }
  }

  /** Tear down any in-flight book-review build/poll and reset its UI + loop guard + banner. */
  private resetBookReviewBuildState(): void {
    this.stopBookReviewProgress();
    this.bookReviewSub?.unsubscribe();
    this.bookReviewStatusSub?.unsubscribe();
    this.bookReviewBuilding = false;
    this.bookReviewProgressPercent = null;
    this.bookReviewProgressMessage = '';
    this.bookReviewStatus = null;
    // The previous context's read failure says nothing about the new one: back to "not known yet".
    this.setStatusUnreadable(false);
    this.bookReviewHandledTerminalJobId = null;
    this.bookReviewBuildOutcome = null;
    this.bookReviewBuildOutcomeMessage = '';
    this.bookReviewBuildOutcomeCount = null;
    this.bookReviewPendingPostBuildReconcile = false;
    // Clear the captured build-shape so a previous book's / build's window detail never leaks after a context
    // switch (the getters then fall back to the current status, i.e. hidden until the next build terminal).
    this.bookReviewBuildWindowCount = null;
    this.bookReviewBuildRanContinuityReduce = null;
    this.bookReviewBuildFailedWindows = null;
  }

  /** Consent confirmed: start (or no-op) the book review build. */
  onBuildBookReview(): void {
    if (!this.bookId) return;
    if (this.bookReviewBuilding) return;
    const bookId = this.bookId;
    const language = this.reviewLanguage;
    this.stopBookReviewProgress();
    this.bookReviewBuilding = true;
    this.bookReviewProgressPercent = null;
    this.bookReviewProgressMessage = '';
    // Clear any prior failed/degraded banner: a fresh build supersedes the last outcome.
    this.bookReviewBuildOutcome = null;
    this.bookReviewBuildOutcomeMessage = '';
    this.bookReviewBuildOutcomeCount = null;
    this.bookReviewPendingPostBuildReconcile = false;
    this.bookReviewHandledTerminalJobId = null;
    // Do NOT clear the captured build-shape here: it describes the review on screen, and a build that turns
    // out a no-op (no jobId, so no terminal to repopulate it) leaves that review unchanged. It is set only on
    // a 'succeeded' terminal and cleared only on a context switch.
    // Emit 'building' at the START so the host unmounts the findings panel for the duration; otherwise it
    // keeps the PREVIOUS findings on screen and the post-build emit changes nothing, so it never re-reads.
    this.reviewStateChange.emit(this.bookReviewState);
    this.cdr.detectChanges();

    this.bookReviewSub?.unsubscribe();
    this.bookReviewSub = this.bookReviewService.buildReview(bookId, language).subscribe({
      next: (resp) => {
        if (this.bookId !== bookId || this.reviewLanguage !== language) return;
        if (resp.noOp || !resp.jobId) {
          this.bookReviewBuilding = false;
          this.loadBookReviewStatus();
          this.cdr.detectChanges();
          return;
        }
        this.pollBookReviewBuild(bookId, resp.jobId, language);
      },
      error: () => {
        if (this.bookId !== bookId || this.reviewLanguage !== language) return;
        this.bookReviewBuilding = false;
        this.bookReviewProgressMessage = '';
        // The build failed to even START (no job id): surface a FAILED outcome, as the poll error handler
        // does, rather than a silent no-op. No job ran, so there is nothing to refresh from status.
        this.bookReviewBuildOutcome = 'failed';
        this.bookReviewBuildOutcomeMessage = '';
        this.bookReviewBuildOutcomeCount = null;
        this.cdr.detectChanges();
      },
    });
  }

  /** Poll the book-review build job and refresh status when it reaches a terminal state. */
  private pollBookReviewBuild(bookId: string, jobId: string, lang: string): void {
    // Publish to the job registry, the one truth the editor (`activeJobs$`) and the Activity Center (`jobs$`)
    // read; this row still keeps its own state and poll below.
    // track() is idempotent per jobId, so the fresh-build and reattach paths both route through here.
    this.jobRegistry.track('review', bookId, jobId);
    this.stopBookReviewProgress();
    const stop$ = new Subject<void>();
    this.bookReviewProgressStop$ = stop$;
    this.bookReviewService.getReviewProgress(bookId, jobId, stop$).subscribe({
      next: (p) => {
        if (this.bookId !== bookId || this.reviewLanguage !== lang) return;
        const status = (p.status ?? '').toLowerCase();
        this.bookReviewProgressMessage = p.message ?? '';
        this.bookReviewProgressPercent =
          status === 'succeeded'
            ? 100
            : (Number.isFinite(p.estimatedCompletionPercent)
                ? Math.max(0, Math.min(100, p.estimatedCompletionPercent))
                : this.bookReviewProgressPercent);
        if (status === 'succeeded' || status === 'failed' || status === 'canceled') {
          this.bookReviewBuilding = false;
          this.stopBookReviewProgress();
          this.bookReviewHandledTerminalJobId = jobId;
          // Capture the build-shape from THIS terminal BEFORE loadBookReviewStatus() below replaces the status
          // with the zeroed probe. ONLY a 'succeeded' terminal (degraded included) persisted, so only it changes
          // the shape. A failed or canceled terminal skipped the persist: the review on screen is the prior one
          // and the captured shape still describes it, so do NOT null it here.
          if (status === 'succeeded') {
            this.bookReviewBuildWindowCount = p.bookReviewWindowCount ?? null;
            this.bookReviewBuildRanContinuityReduce = p.bookReviewRanContinuityReduce ?? null;
            this.bookReviewBuildFailedWindows = p.bookReviewFailedWindows ?? null;
          }
          // Surface the terminal outcome so a total failure is not a silent green finish.
          // FAILED = all dimensions failed (no findings); a SUCCEEDED message that flags failed dimensions
          // ("built with warnings ... (N failed)") is a PARTIAL/degraded build. Canceled shows nothing.
          const msg = p.message ?? '';
          if (status === 'failed') {
            this.bookReviewBuildOutcome = 'failed';
            this.bookReviewBuildOutcomeMessage = msg;
          } else if (status === 'succeeded' && /with warnings|failed\)/i.test(msg)) {
            this.bookReviewBuildOutcome = 'degraded';
            this.bookReviewBuildOutcomeMessage = msg;
          } else {
            this.bookReviewBuildOutcome = null;
            this.bookReviewBuildOutcomeMessage = '';
          }
          // The just-completed count is not in the progress payload; clear it and let the post-build
          // reconcile repopulate it (degraded case). Flag the reconcile so the FIRST status response after
          // this terminal applies it, even if an overlapping ordinary refresh cancels the fetch just below.
          this.bookReviewBuildOutcomeCount = null;
          this.bookReviewPendingPostBuildReconcile = true;
          this.loadBookReviewStatus();
        }
        this.cdr.detectChanges();
      },
      error: () => {
        if (this.bookId !== bookId || this.reviewLanguage !== lang) return;
        this.bookReviewBuilding = false;
        this.stopBookReviewProgress();
        this.bookReviewHandledTerminalJobId = jobId;
        // The progress poll itself errored (job lost / network): treat as a failed build so the user is not
        // left on a silent in-flight state. The localized generic copy renders when no server message exists.
        this.bookReviewBuildOutcome = 'failed';
        this.bookReviewBuildOutcomeMessage = '';
        this.bookReviewBuildOutcomeCount = null;
        // Flag the post-build reconcile so a later status showing a ready review clears this optimistic
        // 'failed' even if the refresh issued below is canceled by an overlapping ordinary fetch.
        this.bookReviewPendingPostBuildReconcile = true;
        this.loadBookReviewStatus();
        this.cdr.detectChanges();
      },
    });
  }

  /** 'rtl' for Hebrew (default), 'ltr' for English. Drives [dir] on the review status row. */
  get bookReviewDir(): 'rtl' | 'ltr' {
    return this.reviewLanguage.toLowerCase().startsWith('en') ? 'ltr' : 'rtl';
  }

  /**
   * Derived state for the book-review status row. BUILDING is client-tracked (bookReviewBuilding) so it
   * wins over the snapshot read while a job is in flight.
   * GATE: when briefs are missing, the row shows a hint instead of a build action.
   * 'ready' comes ONLY from the backend readiness gate (s.ready) — never re-derived from hasReview — so the
   * row can't show the green ready/findings line when the review is not actually ready.
   */
  get bookReviewState(): BookReviewState {
    if (this.bookReviewBuilding) return 'building';
    const s = this.bookReviewStatus;
    if (!s) return 'unknown';
    if (!s.hasBriefs) return 'needs-summary';
    if (s.hasReview && (s.staleVsBriefs || s.builtWithDifferentModel)) return 'stale';
    if (s.ready) return 'ready';
    return s.hasReview ? 'stale' : 'not-built';
  }

  /**
   * What this build would have to read, from the shared spine predicate - one authority for the spine's
   * stages and this row.
   */
  get buildInputs(): BuildInputs {
    return buildInputsFor(this.chapterCount, this.chaptersWithText);
  }

  /**
   * Nothing on this row can run: the book has no chapters, or its chapters carry no text. Disabled with
   * the reason, never hidden. An unarrived chapter list cannot disable a build: a null `chapterCount`
   * answers `unknown`, and so does a null `chaptersWithText` unless `chapterCount` is an arrived 0.
   */
  get blockedByImport(): boolean {
    return buildIsRefused(this.buildInputs);
  }

  /** The sentence beside the disabled action: the book has no chapters, or its chapters are empty. */
  get blockedReason(): string {
    return this.bookReviewLabel(this.buildInputs === 'no-text' ? 'needsText' : 'needsImport');
  }

  /**
   * The gate sentence for the `needs-summary` state. It names the BRIEFS when the briefs are the real
   * prerequisite, and the import or the writing when there is nothing to build briefs FROM - because in
   * those cases the briefs cannot be built either, and pointing the author at a refused row is a diagnosis
   * with no fix attached.
   */
  get bookReviewGateHint(): string {
    return this.blockedByImport ? this.blockedReason : this.bookReviewLabel('needsSummary');
  }

  /** True when the review exists but was built with a different model (drives the cross-model warning). */
  get bookReviewBuiltWithDifferentModel(): boolean {
    return !!this.bookReviewStatus?.builtWithDifferentModel;
  }

  /** Localized, timezone-aware "updated <relative time>" for the last review build. */
  get bookReviewUpdatedRelative(): string {
    const s = this.bookReviewStatus;
    if (!s?.lastUpdatedAt) return '';
    const lang = this.reviewLanguage.toLowerCase().startsWith('en') ? 'en' : 'he';
    return formatRelativeTime(s.lastUpdatedAt, lang);
  }

  /** Localized labels for the book-review status row. he default, en when book language is English.
   *  DRAFT Hebrew strings - flag for native-speaker review before sign-off. */
  bookReviewLabel(key: string): string {
    const lang = this.reviewLanguage.toLowerCase().startsWith('en') ? 'en' : 'he';
    // DRAFT (Hebrew): all `he` strings below need native-speaker review.
    const he: Record<string, string> = {
      title: 'עריכה התפתחותית',
      notBuilt: 'טרם נבנה',
      // GERUND, not imperative (the button-voice rule in `src/docs/HEBREW_NATIVE_REVIEW.md`), matching
      // the style-baseline row's בנייה / רענון and the spine's own בניית… / בנייה מחדש של… forms.
      // The "building" copy uses the app's ellipsis character, not three ASCII dots.
      buildNow: 'בנייה',
      building: 'בונה סקירה…',
      refresh: 'רענון',
      updated: 'עודכן',
      findings: 'ממצאים',
      consentTitle: 'בניית סקירה התפתחותית',
      consentBody: 'פעולה זו תנתח את הספר ותזהה ממצאים עריכתיים לפי ממד: עלילה, דמויות, קצב, טון, נושא ורציפות.',
      confirm: 'אישור',
      cancel: 'ביטול',
      // No model, provider or version identity may reach a client surface, so this says that the
      // configuration differs and not what differs, as the spine's `configuration-changed` sentence does.
      // book-dashboard-status-row-label-consistency.spec.ts pins, on all three rows, that it names no model
      // and says the configuration differs.
      crossModelWarning: 'הסקירה נבנתה בהגדרה שונה מזו הפעילה כעת. רעננו אותה לקבלת תוצאות מדויקות.',
      needsSummary: 'הסקירה ההתפתחותית דורשת תקצירי ספר. בנו תחילה את תקצירי הספר.',
      // The zero-chapter gate: naming the briefs there would point at a row that is refused too.
      needsImport: 'אין עדיין פרקים בספר. צריך קודם להעלות כתב יד או להוסיף פרק.',
      // final-r02: the same gate one step further out - the chapters exist, the words do not. DRAFT Hebrew.
      needsText: 'הפרקים בספר עדיין ריקים. צריך קודם לכתוב בהם או להעלות כתב יד.',
      buildFailed: 'בניית הסקירה נכשלה: אף ממד לא הניב ממצאים. נסו שוב; אם התקלה חוזרת ייתכן שהספר גדול מדי עבור המודל.',
      buildDegraded: 'הסקירה נבנתה חלקית: חלק מהממדים נכשלו. התוצאות עשויות להיות חסרות; רעננו כדי לנסות שוב.',
      buildDegradedWithCount: 'הסקירה נבנתה חלקית: {count} ממצאים נשמרו, אך חלק מהממדים נכשלו. התוצאות עשויות להיות חסרות; רעננו כדי לנסות שוב.',
      // wb4-c06 coverage strings — DRAFT: needs native-speaker review.
      /** "Reviewed N/N chapters" shown in READY state (chaptersReviewed/chaptersTotal substituted by the getter). */
      reviewedChapters: 'נסקרו {reviewed}/{total} פרקים',
      /** Subtle detail shown only when windowCount > 0 (not persisted; hidden on status-probe reload). */
      windowDetail: '{windows} חלונות',
      /** Added to window detail when ranContinuityReduce is true. */
      continuityPass: 'מעבר רציפות',
      /** PARTIAL warning shown only when failedWindows > 0. */
      partialWindowsFailed: '{failed} חלונות נכשלו',
    };
    const en: Record<string, string> = {
      title: 'Developmental review',
      notBuilt: 'Not built',
      buildNow: 'Build now',
      building: 'Building review...',
      refresh: 'Refresh',
      updated: 'Updated',
      findings: 'findings',
      consentTitle: 'Build developmental review',
      consentBody: 'This will analyze the book and identify editorial findings across plot, character, pacing, tone, theme, and continuity.',
      confirm: 'Confirm',
      cancel: 'Cancel',
      crossModelWarning: 'The review was built under a different configuration than the one now active. Refresh it for accurate results.',
      needsSummary: 'The developmental review requires book briefs. Build the book summary first.',
      needsImport: 'This book has no chapters yet. Import a manuscript or add a chapter first.',
      needsText: 'The chapters in this book are still empty. Write in them or import a manuscript first.',
      buildFailed: 'The review build failed: no dimension produced findings. Try again; if it persists the book may be too large for the model.',
      buildDegraded: 'The review built partially: some dimensions failed. Results may be incomplete; refresh to try again.',
      buildDegradedWithCount: 'The review built partially: {count} findings were saved, but some dimensions failed. Results may be incomplete; refresh to try again.',
      /** "Reviewed N/N chapters" shown in READY state. */
      reviewedChapters: 'Reviewed {reviewed}/{total} chapters',
      /** Subtle detail shown only when windowCount > 0. */
      windowDetail: '{windows} windows',
      /** Added to window detail when ranContinuityReduce is true. */
      continuityPass: 'continuity pass',
      /** PARTIAL warning shown only when failedWindows > 0. */
      partialWindowsFailed: '{failed} windows failed',
    };
    const map = lang === 'he' ? he : en;
    return map[key] ?? key;
  }

  /**
   * "Reviewed N/N chapters" label for the READY state, from the persisted chaptersReviewed/chaptersTotal.
   * Empty when chaptersTotal is 0 (no data yet).
   */
  get bookReviewCoverageText(): string {
    const s = this.bookReviewStatus;
    if (!s || !s.chaptersTotal) return '';
    const base = this.bookReviewLabel('reviewedChapters')
      .replace('{reviewed}', String(s.chaptersReviewed))
      .replace('{total}', String(s.chaptersTotal));
    const pct = (s.chaptersReviewed / s.chaptersTotal * 100);
    const pctStr = Number.isInteger(pct) ? String(pct) : pct.toFixed(1).replace(/\.0$/, '');
    return `${base} (${pctStr}%)`;
  }

  /**
   * Window/continuity-pass detail for the READY state ("W windows" or "W windows, continuity pass"), only
   * when the window count > 0. Build-shape is 0/false on the status probe, so it reads the shape captured
   * at the last live build terminal (bookReviewBuild*), with the status DTO as a fallback. `??`, not `||`,
   * so a captured 0 (a build with no windows) HIDES the detail rather than falling through.
   */
  get bookReviewWindowDetail(): string {
    const s = this.bookReviewStatus;
    if (!s) return '';
    const windowCount = this.bookReviewBuildWindowCount ?? s.windowCount;
    if (!windowCount) return '';
    const ranContinuity = this.bookReviewBuildRanContinuityReduce ?? s.ranContinuityReduce;
    const windowPart = this.bookReviewLabel('windowDetail').replace('{windows}', String(windowCount));
    return ranContinuity
      ? `${windowPart}, ${this.bookReviewLabel('continuityPass')}`
      : windowPart;
  }

  /**
   * PARTIAL warning text for the READY state when a window failed. Failed-window count is BUILD-SHAPE (0 on the
   * status probe), so it is read from the TRANSIENT shape captured at the last live build terminal, with the
   * status DTO as a fallback. Nullish-coalesce so a captured 0 hides the warning. Empty when no window failed.
   */
  get bookReviewPartialWarningText(): string {
    const s = this.bookReviewStatus;
    if (!s) return '';
    const failedWindows = this.bookReviewBuildFailedWindows ?? s.failedWindows;
    if (!failedWindows) return '';
    return this.bookReviewLabel('partialWindowsFailed').replace('{failed}', String(failedWindows));
  }

  /**
   * The build-outcome banner message. ALWAYS localized copy: the raw BE terminal message
   * (bookReviewBuildOutcomeMessage) is hardcoded English and must NOT reach Hebrew users. The degraded copy
   * uses bookReviewBuildOutcomeCount (from the POST-BUILD status refresh), NOT bookReviewStatus.findingCount,
   * which is still the pre-build snapshot when the terminal first renders this. Unknown count: the plain
   * copy. Empty when there is no outcome to show.
   */
  get bookReviewBuildOutcomeText(): string {
    if (this.bookReviewBuildOutcome === 'failed') {
      return this.bookReviewLabel('buildFailed');
    }
    if (this.bookReviewBuildOutcome === 'degraded') {
      const count = this.bookReviewBuildOutcomeCount ?? 0;
      return count > 0
        ? this.bookReviewLabel('buildDegradedWithCount').replace('{count}', String(count))
        : this.bookReviewLabel('buildDegraded');
    }
    return '';
  }

  /**
   * Open the book-review consent prompt. Guards: must not open if briefs are missing (build is gated), and
   * must not open on a book this build cannot read at all (no chapters, or chapters with no text in them),
   * where a consent prompt would offer to analyse nothing.
   */
  openBookReviewConsent(): void {
    if (this.blockedByImport) return;
    if (this.bookReviewStatus && !this.bookReviewStatus.hasBriefs) return;
    this.showBookReviewConsent = true;
  }

  cancelBookReviewConsent(): void {
    this.showBookReviewConsent = false;
  }

  /** Confirm book-review consent -> close the prompt and start the build (no-op while building / no briefs).
   *  onBuildBookReview() emits the 'building' state, so this path also unmounts the host findings panel. */
  confirmBookReviewBuild(): void {
    this.showBookReviewConsent = false;
    if (this.bookReviewBuilding) return;
    // Final safety guard: if briefs have disappeared since the consent was opened, do not build.
    if (this.bookReviewStatus && !this.bookReviewStatus.hasBriefs) return;
    this.onBuildBookReview();
  }
}
