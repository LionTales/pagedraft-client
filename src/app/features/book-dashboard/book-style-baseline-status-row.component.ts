import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, Input, OnChanges, OnDestroy, SimpleChanges } from '@angular/core';
import { Subject, Subscription } from 'rxjs';
import { BookStyleBaselineStatusDto } from '../../core/models/style-baseline';
import { StyleBaselineService } from '../../core/services/style-baseline.service';
import { AnalysisProgressService } from '../../core/services/analysis-progress.service';
import { JobRegistryService } from '../../core/services/job-registry.service';
import { formatRelativeTime } from '../../core/utils/relative-time';
import { BuildInputs, buildInputsFor, buildIsRefused } from '../../shared/stage-spine/stage-spine.model';

/**
 * The book-wide writing-style build on the book dashboard: its status, rebuild action, consent prompt,
 * cost estimate and paid-tier note. It reads every chapter and spends whole-book cost, so its consent is
 * asked here, where the whole-book actions live, not on a per-chapter surface.
 *
 * Deliberately a near-mirror of {@link BookSummaryStatusRowComponent}: same status / consent / estimate /
 * activity-entry anatomy, same (book, language) keying, same reattach path, same registry `track()`.
 *
 * Author-facing copy names the book's own writing style, not "baseline" (engineering vocabulary), and
 * carries a one-line explanation of what it is for. NO MODEL IDENTITY in this component's copy: the
 * paid-tier note names a tier and a third-party provider in the abstract, never a vendor, model or version.
 */
@Component({
  selector: 'app-book-style-baseline-status-row',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './book-style-baseline-status-row.component.html',
  styleUrl: './book-status-row.scss',
})
export class BookStyleBaselineStatusRowComponent implements OnChanges, OnDestroy {
  @Input() bookId: string | null = null;
  /** Book language (e.g. 'he', 'en'). Defaults to 'he'. Drives localization, [dir], and the status key. */
  @Input() bookLanguage: string | null = null;
  /**
   * Bumped by the host when a per-chapter surface (the Linguistic result's "deviations need the baseline"
   * hint) asks to be sent here. A change scrolls this row into view, so the pointer lands on the thing it
   * points at rather than on the top of a long dashboard. Zero means "nobody asked". Only a LATER change
   * scrolls: the first binding never does, even when it already carries a non-zero token.
   */
  @Input() focusToken = 0;
  /**
   * How many chapters the book has, from the host's already-loaded chapter list: the same number the stage
   * spine derives its stages from, so this row cannot offer a build the spine above it shows as blocked by
   * Import. `null` means NOT KNOWN YET, never empty. Only an explicit `0` refuses anything.
   */
  @Input() chapterCount: number | null = null;
  /**
   * How many of those chapters carry any text, from the same host getter: the second half of the same
   * precondition (chapters created empty). Both counts go through {@link buildInputsFor}, the predicate
   * the spine's own stages read. `null` means NOT KNOWN YET, never zero.
   */
  @Input() chaptersWithText: number | null = null;

  /** Latest status read for this (book, language); null while loading / no book. */
  styleBaselineStatus: BookStyleBaselineStatusDto | null = null;
  /** True while a build job is in flight (client-tracked; drives the BUILDING state). */
  styleBaselineBuilding = false;
  /** Live build progress 0..100 (null = indeterminate). */
  styleBaselineProgressPercent: number | null = null;
  /** True while the consent prompt is open. */
  showBaselineConsent = false;

  private baselineProgressStop$: Subject<void> | null = null;
  private baselineBuildSub: Subscription | null = null;
  private baselineStatusSub: Subscription | null = null;
  /** Loop guard: a jobId already driven to terminal here will not reattach. */
  private baselineHandledTerminalJobId: string | null = null;

  constructor(
    private styleBaselineService: StyleBaselineService,
    private analysisProgressService: AnalysisProgressService,
    private jobRegistry: JobRegistryService,
    private cdr: ChangeDetectorRef,
  ) {}

  /** Effective book language for baseline calls (defaults to 'he'). */
  private get baselineLanguage(): string {
    return (this.bookLanguage?.trim()) || 'he';
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['bookId'] || changes['bookLanguage']) {
      // A consent opened for the PREVIOUS book/language must never be confirmable into the new one.
      this.showBaselineConsent = false;
      this.resetBuildState();
      if (this.bookId) this.loadStyleBaselineStatus();
    }
    if (changes['focusToken'] && !changes['focusToken'].firstChange && this.focusToken > 0) {
      this.scrollSelfIntoView();
    }
  }

  ngOnDestroy(): void {
    this.stopProgress();
    this.baselineBuildSub?.unsubscribe();
    this.baselineStatusSub?.unsubscribe();
    this.baselineHandledTerminalJobId = null;
  }

  /** Fetch the current baseline status for this (book, language) and update the row. */
  loadStyleBaselineStatus(): void {
    if (!this.bookId) {
      this.styleBaselineStatus = null;
      return;
    }
    const bookId = this.bookId;
    const lang = this.baselineLanguage;
    this.baselineStatusSub?.unsubscribe();
    this.baselineStatusSub = this.styleBaselineService.getStyleBaselineStatus(bookId, lang).subscribe({
      next: (status) => {
        if (this.bookId !== bookId || this.baselineLanguage !== lang) return;
        this.styleBaselineStatus = status;
        if (status.ready && this.styleBaselineBuilding && this.styleBaselineProgressPercent === 100) {
          this.styleBaselineBuilding = false;
        }
        // Reattach to an in-progress build (this reload, another tab, or the session before it).
        if (
          status.activeBuildJobId &&
          status.activeBuildJobId !== this.baselineHandledTerminalJobId &&
          !this.styleBaselineBuilding &&
          !this.baselineProgressStop$
        ) {
          this.styleBaselineBuilding = true;
          this.styleBaselineProgressPercent = null;
          this.pollBaselineBuild(bookId, status.activeBuildJobId, lang);
        }
        this.cdr.detectChanges();
      },
      error: () => { /* leave current; the row hides when the state is unknown */ },
    });
  }

  private stopProgress(): void {
    if (this.baselineProgressStop$) {
      this.baselineProgressStop$.next();
      this.baselineProgressStop$.complete();
      this.baselineProgressStop$ = null;
    }
  }

  private resetBuildState(): void {
    this.stopProgress();
    this.baselineBuildSub?.unsubscribe();
    this.baselineStatusSub?.unsubscribe();
    this.styleBaselineBuilding = false;
    this.styleBaselineProgressPercent = null;
    this.styleBaselineStatus = null;
    this.baselineHandledTerminalJobId = null;
  }

  /** Consent confirmed: start (or no-op) the build. */
  onBuildStyleBaseline(): void {
    if (!this.bookId || this.styleBaselineBuilding) return;
    const bookId = this.bookId;
    const language = this.baselineLanguage;
    this.stopProgress();
    this.styleBaselineBuilding = true;
    this.styleBaselineProgressPercent = null;
    this.baselineHandledTerminalJobId = null;
    this.cdr.detectChanges();

    this.baselineBuildSub?.unsubscribe();
    this.baselineBuildSub = this.styleBaselineService.buildStyleBaseline(bookId, language).subscribe({
      next: (resp) => {
        if (this.bookId !== bookId || this.baselineLanguage !== language) return;
        if (resp.noOp || !resp.jobId) {
          this.styleBaselineBuilding = false;
          this.loadStyleBaselineStatus();
          this.cdr.detectChanges();
          return;
        }
        this.pollBaselineBuild(bookId, resp.jobId, language);
      },
      error: () => {
        if (this.bookId !== bookId || this.baselineLanguage !== language) return;
        this.styleBaselineBuilding = false;
        this.cdr.detectChanges();
      },
    });
  }

  /** Poll the build job and refresh status when it reaches a terminal state. */
  private pollBaselineBuild(bookId: string, jobId: string, lang: string): void {
    // One activity entry for this build. track() is idempotent per jobId, so the fresh-build and reattach
    // paths both route through here.
    this.jobRegistry.track('style-baseline', bookId, jobId);
    this.stopProgress();
    const stop$ = new Subject<void>();
    this.baselineProgressStop$ = stop$;
    this.analysisProgressService.pollStyleBaselineProgress(bookId, jobId, stop$).subscribe({
      next: (p) => {
        if (this.bookId !== bookId || this.baselineLanguage !== lang) return;
        const status = (p.status ?? '').toLowerCase();
        this.styleBaselineProgressPercent =
          status === 'succeeded'
            ? 100
            : (Number.isFinite(p.estimatedCompletionPercent)
                ? Math.max(0, Math.min(100, p.estimatedCompletionPercent))
                : this.styleBaselineProgressPercent);
        if (status === 'succeeded' || status === 'failed' || status === 'canceled') {
          this.styleBaselineBuilding = false;
          this.stopProgress();
          this.baselineHandledTerminalJobId = jobId;
          this.loadStyleBaselineStatus();
        }
        this.cdr.detectChanges();
      },
      error: () => {
        if (this.bookId !== bookId || this.baselineLanguage !== lang) return;
        this.styleBaselineBuilding = false;
        this.stopProgress();
        this.baselineHandledTerminalJobId = jobId;
        this.loadStyleBaselineStatus();
        this.cdr.detectChanges();
      },
    });
  }

  /**
   * A tier write landed somewhere on this page, so the ACTIVE MODEL may have moved and
   * `builtWithDifferentModel` on this status is computed against exactly that. Routed through the same
   * loader every other read uses, so the re-read supersedes an overlapping one instead of racing it.
   */
  onTierChanged(): void {
    this.loadStyleBaselineStatus();
  }

  /** 'rtl' for Hebrew (default), 'ltr' for English. Book-scoped chrome follows the book. */
  get baselineDir(): 'rtl' | 'ltr' {
    return this.baselineLanguage.toLowerCase().startsWith('en') ? 'ltr' : 'rtl';
  }

  /** Derived state. BUILDING is client-tracked so it wins over the snapshot while a job is in flight. */
  get baselineState(): 'building' | 'not-built' | 'ready' | 'stale' | 'unknown' {
    if (this.styleBaselineBuilding) return 'building';
    const s = this.styleBaselineStatus;
    if (!s) return 'unknown';
    if (s.hasBaseline && (s.staleCount > 0 || s.builtWithDifferentModel)) return 'stale';
    if (s.ready) return 'ready';
    if (!s.hasBaseline && s.builtChapters === 0) return 'not-built';
    return s.hasBaseline ? 'ready' : 'not-built';
  }

  /**
   * What this measurement would have to read, from the shared spine predicate - one authority for the
   * spine's stages and this row.
   */
  get buildInputs(): BuildInputs {
    return buildInputsFor(this.chapterCount, this.chaptersWithText);
  }

  /**
   * This whole-book measurement has nothing to read (no chapters, or chapters with no text in them), so
   * every action on the row is DISABLED WITH THE REASON stated beside it, never hidden. An unarrived
   * chapter list cannot disable a build: a null `chapterCount` answers `unknown`, and so does a null
   * `chaptersWithText` unless `chapterCount` is an arrived 0.
   */
  get blockedByImport(): boolean {
    return buildIsRefused(this.buildInputs);
  }

  /** The sentence beside the disabled action: the book has no chapters, or its chapters are empty. */
  get blockedReason(): string {
    return this.baselineLabel(this.buildInputs === 'no-text' ? 'needsText' : 'needsImport');
  }

  /** True when a baseline exists but was built with a different model (drives the cross-model warning). */
  get baselineBuiltWithDifferentModel(): boolean {
    return !!this.styleBaselineStatus?.builtWithDifferentModel;
  }

  /** Coverage string "N/N" from the status read. */
  get baselineCoverage(): string {
    const s = this.styleBaselineStatus;
    if (!s) return '';
    return `${s.builtChapters}/${s.totalChapters}`;
  }

  /** Localized, timezone-aware "updated <relative time>". Empty when never built. */
  get baselineUpdatedRelative(): string {
    const s = this.styleBaselineStatus;
    if (!s?.lastUpdatedAt) return '';
    return formatRelativeTime(s.lastUpdatedAt, this.baselineDir === 'ltr' ? 'en' : 'he');
  }

  /**
   * Build estimate for the consent prompt, e.g. "~3 chapters, ~2 min" (+ "~$0.12" when paid). Both counts
   * get a singular form.
   *
   * The chapter figure is the smaller of the server's `chaptersToBuild` and `chaptersWithText`: the server
   * counts an EMPTY chapter as needing a build forever, though
   * `AnalysisContextService.LoadOrBuildChapterStyleProfileAsync` never measures blank text. Zero chapters
   * means zero minutes (an explicit rebuild with nothing to build is a server no-op); the one-minute floor
   * only keeps a real small build from rounding to "~0 min".
   */
  get baselineConsentEstimate(): string {
    const s = this.styleBaselineStatus;
    if (!s) return '';
    const chapters = this.chaptersWithText === null
      ? s.chaptersToBuild
      : Math.min(s.chaptersToBuild, this.chaptersWithText);
    const minutes = chapters > 0 ? Math.max(1, Math.ceil((s.estimatedSeconds || 0) / 60)) : 0;
    let phrase: string;
    if (this.baselineDir === 'ltr') {
      const chapterWord = chapters === 1 ? 'chapter' : 'chapters';
      phrase = `~${chapters} ${chapterWord}, ~${minutes} min`;
    } else {
      const chapterWord = chapters === 1 ? 'פרק' : 'פרקים';
      const minuteWord = minutes === 1 ? 'דקה' : 'דקות';
      phrase = `~${chapters} ${chapterWord}, ~${minutes} ${minuteWord}`;
    }
    if (s.estimatedUsd != null) phrase += `, ~$${this.formatUsd(s.estimatedUsd)}`;
    return phrase;
  }

  /**
   * True when the estimate carries a real price, i.e. the build would run on a paid provider. Keyed on the
   * same `estimatedUsd != null` predicate the estimate string uses, so the figure and its explanation can
   * never appear apart.
   */
  get baselineConsentIsPaid(): boolean {
    return this.styleBaselineStatus?.estimatedUsd != null;
  }

  private formatUsd(usd: number): string {
    if (!Number.isFinite(usd)) return '0';
    return usd < 1 ? usd.toFixed(2) : usd.toFixed(2).replace(/\.00$/, '');
  }

  /** Localized labels. he default, en when the book language is English. DRAFT Hebrew (w8 native sweep). */
  baselineLabel(key: string): string {
    const he: Record<string, string> = {
      title: 'סגנון הכתיבה של הספר',
      what: 'מדידה של האופן שבו הספר כתוב בדרך כלל, כדי שניתוח לשוני של פרק יוכל לסמן פרק שחורג ממנו.',
      notBuilt: 'טרם נבנה',
      // GERUND, not imperative, matching the stage spine's בניית… / בנייה מחדש של… forms.
      buildNow: 'בנייה',
      building: 'בונה…',
      refresh: 'רענון',
      rebuild: 'בנייה מחדש',
      coverage: 'כיסוי',
      updated: 'עודכן',
      stalePrefix: 'פרקים שהשתנו:',
      consentTitle: 'בניית סגנון הכתיבה של הספר',
      consentBody: 'פעולה זו תנתח את פרקי הספר כדי למדוד את סגנון הכתיבה שלו.',
      consentPaidNote: 'הסכום מוצג משום שהספר מוגדר לשכבת חשיבה, שרצה על מודל בענן. טקסט הפרקים יישלח לספק צד שלישי ויוצא מהמחשב הזה. אפשר לשנות זאת בקטע ההגדרות בהמשך הדף.',
      confirm: 'אישור',
      cancel: 'ביטול',
      // Aligned to the spine's `configuration-changed` sentence: no model, provider or version identity
      // may reach a client surface.
      crossModelWarning: 'המדידה נבנתה בהגדרה שונה מזו הפעילה כעת. רעננו אותה לקבלת תוצאות מדויקות.',
      // The blocked-by-import reason, in the same words the briefs row and the spine's blocked row use.
      needsImport: 'אין עדיין פרקים בספר. צריך קודם להעלות כתב יד או להוסיף פרק.',
      // final-r02: the SECOND refusal - the chapters are there, the words are not. DRAFT Hebrew.
      needsText: 'הפרקים בספר עדיין ריקים. צריך קודם לכתוב בהם או להעלות כתב יד.',
    };
    const en: Record<string, string> = {
      title: "Your book's writing style",
      what: 'A measurement of how this book usually reads, so a chapter that drifts from it can be flagged in the Linguistic pass.',
      notBuilt: 'Not built',
      buildNow: 'Build now',
      building: 'Building...',
      refresh: 'Refresh',
      rebuild: 'Rebuild',
      coverage: 'Coverage',
      updated: 'Updated',
      stalePrefix: 'Chapters changed:',
      consentTitle: "Build your book's writing style",
      consentBody: 'This will analyze the book chapters to measure how the book is written.',
      consentPaidNote: 'The amount is shown because this book is set to the thinking tier, which runs on a cloud model. The chapter text is sent to a third-party provider and leaves this machine. You can change this in the Settings section further down this page.',
      confirm: 'Confirm',
      cancel: 'Cancel',
      crossModelWarning: 'The measurement was built under a different configuration than the one now active. Refresh it for accurate results.',
      needsImport: 'This book has no chapters yet. Import a manuscript or add a chapter first.',
      needsText: 'The chapters in this book are still empty. Write in them or import a manuscript first.',
    };
    const map = this.baselineDir === 'ltr' ? en : he;
    return map[key] ?? key;
  }

  openBaselineConsent(): void {
    // The disabled attribute is the user-facing guard; this is the same refusal where the build actually
    // starts, so no programmatic path can open a consent prompt for a book with nothing to measure.
    if (this.blockedByImport) return;
    this.showBaselineConsent = true;
  }

  cancelBaselineConsent(): void {
    this.showBaselineConsent = false;
  }

  /** Confirm consent -> close the prompt and start the build (no-op while a build is already running). */
  confirmBaselineBuild(): void {
    this.showBaselineConsent = false;
    if (this.styleBaselineBuilding) return;
    this.onBuildStyleBaseline();
  }

  /** The host element, so a retargeted pointer from a per-chapter surface can land on this row. */
  private scrollSelfIntoView(): void {
    // Deferred a tick: the host raises the token in the same change-detection pass that switches the
    // panel to Book review, so this row may not be laid out yet when the input arrives.
    setTimeout(() => {
      document
        .querySelector('[data-testid="book-style-baseline-row"]')
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }
}
