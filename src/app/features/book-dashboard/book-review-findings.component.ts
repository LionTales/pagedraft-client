import { CommonModule } from '@angular/common';
import {
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  OnChanges,
  OnDestroy,
  Output,
  SimpleChanges,
} from '@angular/core';
import { Subscription } from 'rxjs';
import {
  BookFinding,
  BookReviewFindingsDto,
  ChapterAnchor,
  Dimension,
  DimensionScore,
  DimensionScoreLabel,
  FindingNavigationTarget,
  FindingStatus,
  Verdict,
} from '../../core/models/book-review';
import { BookReviewService } from '../../core/services/book-review.service';
import { ReviseContextService } from '../../core/services/revise-context.service';
import { chapterDisplayNumber } from '../../core/utils/chapter-number';
import { MarkdownTextComponent } from '../analysis-panel/markdown-text.component';

/** The PATCH verb the lifecycle control runs for a target status (mirrors the service signature). */
type PatchVerb = 'acknowledge' | 'dismiss' | 'done' | 'open';

/**
 * Truncate a finding rationale to a display one-liner for the revise-context chip.
 * Takes the first sentence (up to the first ". " / "." at end) or 120 chars, whichever is shorter.
 * Exported so it can be unit-tested and reused by ChapterFindingsChecklistComponent.
 */
export function truncateOneLiner(rationale: string, maxLen = 120): string {
  if (!rationale) return '';
  // Strip markdown bold markers for a clean plain-text chip label.
  const plain = rationale.replace(/\*\*([^*]+)\*\*/g, '$1').trim();
  // Try first sentence.
  const dotIdx = plain.search(/\.\s|\.$/m);
  const firstSentence = dotIdx > 0 ? plain.slice(0, dotIdx) : plain;
  const candidate = firstSentence.length <= maxLen ? firstSentence : plain.slice(0, maxLen);
  return candidate.trim();
}

/** A finding row enriched with the transient optimistic/error flags the ledger renders. */
interface LedgerFinding extends BookFinding {
  /** True while a status PATCH for this finding is in flight (drives the disabled control + spinner). */
  patching?: boolean;
  /** True after a PATCH error so the row can surface a retry hint. */
  patchError?: boolean;
}

/**
 * The Dimension Scorecard and the keep/improve/cut Findings Ledger for the whole-book developmental
 * review, fed by BookReviewService.getReviewFindings. Advisory only: there is NO accept/apply. The only
 * mutation is the per-finding lifecycle status (open/acknowledged/dismissed/done), set optimistically
 * via patchFindingStatus, reconciled to the server-returned finding, and reverted on error.
 *
 * The host mounts this only when the review status row is READY/STALE, so the not-built,
 * briefs-missing and building states belong to that row and are not re-derived here. This component
 * renders its own empty (zero findings) and error (fetch failed) states. Chapter-anchor chips emit
 * openChapter; navigation is the host's.
 */
@Component({
  selector: 'app-book-review-findings',
  standalone: true,
  imports: [CommonModule, MarkdownTextComponent],
  templateUrl: './book-review-findings.component.html',
  styleUrl: './book-review-findings.component.scss',
})
export class BookReviewFindingsComponent implements OnChanges, OnDestroy {
  @Input() bookId: string | null = null;
  /** Book language (e.g. 'he', 'en'). Defaults to 'he'. Drives localization, [dir], and the findings key. */
  @Input() bookLanguage: string | null = null;
  /**
   * A monotonic refresh token from the host: bumping it (e.g. after a review build terminal) re-reads the
   * findings without changing book/language. Lets the host keep the ledger fresh when the status row's
   * build completes.
   */
  @Input() refreshToken = 0;

  /**
   * Emitted when the reader clicks a chapter-anchor chip; the host focuses the chapter in the editor,
   * and this component does no navigation of its own. The payload is the anchor plus two optional hints
   * (the evidence excerpt for that chapter and the finding id): a host that reads only
   * chapterId/order/title still works, and the hints let the editor land near the passage.
   */
  @Output() openChapter = new EventEmitter<FindingNavigationTarget>();

  /** All findings for the current (book, language); the ledger derives its groups from this list. */
  findings: LedgerFinding[] = [];
  /** Per-dimension rollup scores driving the scorecard (B). */
  scores: DimensionScore[] = [];
  /** True while the findings fetch is in flight (first load / refresh). */
  loading = false;
  /** True when the findings fetch failed (drives the error state; distinct from the empty state). */
  loadError = false;

  /** Active dimension filter from the scorecard; null = all dimensions. Toggles off on re-click. */
  dimensionFilter: Dimension | null = null;
  /** Active verdict filter from the ledger chips; null = all verdicts. Toggles off on re-click. */
  verdictFilter: Verdict | null = null;
  /** Ids of findings whose evidence/suggested-action detail is expanded. */
  expandedIds = new Set<string>();
  /**
   * True after {@link openFinding} cleared an active filter to reach the requested finding, so a line
   * beside the filter chips tells the reader instead of the filter silently vanishing. Cleared on the
   * next manual filter action or context reset.
   */
  filtersClearedNotice = false;

  /** The dimensions rendered in the scorecard + as ledger group order. */
  readonly dimensions: Dimension[] = ['plot', 'character', 'pacing', 'tone', 'theme', 'continuity'];

  /**
   * Memoized scorecard rows and overall score/verdict, rebuilt only when `this.scores` changes: they
   * read ONLY `this.scores` and the static `this.dimensions` order, not language. scorecardRows is read
   * several times per change-detection pass (template, overallScore, overallVerdict). Invalidated by
   * reassigning `this.scores`, which never mutates in place.
   */
  private _scorecardCacheKey: DimensionScore[] | null = null;
  private _scorecardRows: DimensionScore[] = [];
  private _overallScore = 0;
  private _overallVerdict: 'keep' | 'improve' | 'cut' = 'cut';
  /** Active verdicts the ledger groups by (the muted/secondary group is keyed off status, not verdict). */
  readonly verdicts: Verdict[] = ['keep', 'improve', 'cut'];

  /** The latest in-flight GET findings fetch (cancels previous on overlap / context change). */
  private findingsSub: Subscription | null = null;
  /** In-flight status PATCH subscriptions keyed by finding id, so a context change can tear them down. */
  private patchSubs = new Map<string, Subscription>();

  /**
   * A finding the host asked to open (see {@link openFinding}) whose row does not exist yet, typically
   * because the first findings fetch is still in flight. Held exactly as long as a fetch that could
   * still produce the row: {@link settlePendingOpenFinding}, called from both terminals of
   * {@link loadFindings}, drops it once `loading` is false and the row is absent, and
   * {@link resetView} drops it on a book/language change.
   */
  private pendingOpenFindingId: string | null = null;

  constructor(
    private bookReviewService: BookReviewService,
    private cdr: ChangeDetectorRef,
    private reviseContext: ReviseContextService,
    private host: ElementRef<HTMLElement>,
  ) {}

  /** Effective book language for findings calls (defaults to 'he'). */
  private get language(): string {
    return (this.bookLanguage?.trim()) || 'he';
  }

  ngOnChanges(changes: SimpleChanges): void {
    // Findings are keyed by (book, language); a change to either re-reads. A refreshToken bump re-reads
    // the SAME context (e.g. a build just finished). Reset filters/expansion on a context change only.
    if (changes['bookId'] || changes['bookLanguage']) {
      this.resetView();
      this.loadFindings();
    } else if (changes['refreshToken'] && !changes['refreshToken'].firstChange) {
      // Not a reset: a bump re-reads the same context, so the reader's filters and expansion survive it.
      // A request still held here means a fetch is still running; this re-read supersedes it and is the
      // fetch that lands it.
      this.loadFindings();
    }
  }

  ngOnDestroy(): void {
    this.findingsSub?.unsubscribe();
    for (const sub of this.patchSubs.values()) sub.unsubscribe();
    this.patchSubs.clear();
  }

  /** Fetch findings + scores for the current (book, language). Drops a response after a context switch. */
  loadFindings(): void {
    if (!this.bookId) {
      this.findings = [];
      this.scores = [];
      return;
    }
    const bookId = this.bookId;
    const lang = this.language;
    this.loading = true;
    this.loadError = false;
    this.findingsSub?.unsubscribe();
    this.findingsSub = this.bookReviewService.getReviewFindings(bookId, lang).subscribe({
      next: (dto: BookReviewFindingsDto) => {
        if (this.bookId !== bookId || this.language !== lang) return;
        this.findings = (dto.findings ?? []).map((f) => ({ ...f }));
        this.scores = dto.scores ?? [];
        this.loading = false;
        this.loadError = false;
        this.cdr.detectChanges();
        // The rows now exist, so a request held while this fetch was in flight can land.
        this.settlePendingOpenFinding();
      },
      error: () => {
        if (this.bookId !== bookId || this.language !== lang) return;
        this.loading = false;
        this.loadError = true;
        this.cdr.detectChanges();
        // The same settle the success path runs: this fetch is over, so the row it could have produced
        // is never coming.
        this.settlePendingOpenFinding();
      },
    });
  }

  private resetView(): void {
    this.dimensionFilter = null;
    this.verdictFilter = null;
    this.expandedIds.clear();
    this.filtersClearedNotice = false;
    // A held open-finding request is about ONE book's ledger; a book/language switch discards it
    // rather than letting it re-aim at whatever the next ledger happens to contain.
    this.pendingOpenFindingId = null;
    this.findings = [];
    this.scores = [];
    this.loadError = false;
    this.findingsSub?.unsubscribe();
    for (const sub of this.patchSubs.values()) sub.unsubscribe();
    this.patchSubs.clear();
  }

  // The keep/improve/cut counts on each DimensionScore row are the review build's rollup, captured in
  // `this.scores` at load. They do NOT change when the reader dismisses or completes a finding:
  // onStatusAction writes only the finding itself, never `this.scores`. Counts that look stale after a
  // dismissal are correct; they are not a live ledger tally.

  /** The scorecard rows in the canonical dimension order, skipping dimensions with no score row.
   *  Reads from `this.scores` (server build-time rollup) — NOT from `this.findings`.
   *  Memoized: rebuilt only when the `this.scores` reference changes (reassigned wholesale in
   *  loadFindings/resetView), so the per-CD reads (template + overallScore + overallVerdict) share
   *  one Map rebuild. */
  get scorecardRows(): DimensionScore[] {
    this.refreshScorecardCache();
    return this._scorecardRows;
  }

  /**
   * Recompute the memoized scorecard rows + overall score/verdict when the `this.scores` reference
   * changes. `scores` is assigned wholesale (loadFindings, resetView), never mutated in place, so a
   * reference compare is a complete invalidation trigger for everything these values read (`this.scores`
   * + the static `this.dimensions` order). Language is intentionally NOT part of the key: rows/score
   * depend only on scores; localization happens in separate label getters.
   */
  private refreshScorecardCache(): void {
    if (this._scorecardCacheKey === this.scores) return;
    this._scorecardCacheKey = this.scores;

    const byDim = new Map<Dimension, DimensionScore>();
    for (const s of this.scores) byDim.set(s.dimension, s);
    this._scorecardRows = this.dimensions
      .map((d) => byDim.get(d))
      .filter((s): s is DimensionScore => !!s);

    this._overallScore = this.computeOverallScore(this._scorecardRows);
    this._overallVerdict = this.computeOverallVerdict(this._overallScore);
  }

  /** Toggle the dimension filter from a scorecard row click (clears on re-click of the active row). */
  onDimensionClick(dimension: Dimension): void {
    // A manual filter action is the reader's own choice, not the notice's business.
    this.filtersClearedNotice = false;
    this.dimensionFilter = this.dimensionFilter === dimension ? null : dimension;
  }

  /** Toggle the verdict filter from a ledger verdict chip (clears on re-click of the active chip). */
  onVerdictClick(verdict: Verdict): void {
    this.filtersClearedNotice = false;
    this.verdictFilter = this.verdictFilter === verdict ? null : verdict;
  }

  /** Clear both filters (the "all" reset affordance). */
  clearFilters(): void {
    this.filtersClearedNotice = false;
    this.dimensionFilter = null;
    this.verdictFilter = null;
  }

  /** A finding is "active" (top ledger) when open or acknowledged; dismissed/done collapse to the muted group. */
  private isActiveStatus(status: FindingStatus): boolean {
    return status === 'open' || status === 'acknowledged';
  }

  /** Findings passing the current dimension + verdict filters (filters are independent / AND-combined). */
  private get filteredFindings(): LedgerFinding[] {
    return this.findings.filter(
      (f) =>
        (this.dimensionFilter == null || f.dimension === this.dimensionFilter) &&
        (this.verdictFilter == null || f.verdict === this.verdictFilter)
    );
  }

  /** Active (open/acknowledged) findings after filtering - the primary ledger list. */
  get activeFindings(): LedgerFinding[] {
    return this.filteredFindings.filter((f) => this.isActiveStatus(f.status));
  }

  /** Resolved (dismissed/done) findings after filtering - the muted/secondary group (NOT deleted). */
  get resolvedFindings(): LedgerFinding[] {
    return this.filteredFindings.filter((f) => !this.isActiveStatus(f.status));
  }

  /** True when the review is loaded with zero findings at all (the empty state, distinct from filtered-empty). */
  get isEmpty(): boolean {
    return !this.loading && !this.loadError && this.findings.length === 0;
  }

  /** True when filters hide every finding even though some exist (the "no matches" hint, not the empty state). */
  get isFilteredEmpty(): boolean {
    return (
      !this.isEmpty &&
      this.activeFindings.length === 0 &&
      this.resolvedFindings.length === 0 &&
      (this.dimensionFilter != null || this.verdictFilter != null)
    );
  }

  toggleExpand(findingId: string): void {
    if (this.expandedIds.has(findingId)) this.expandedIds.delete(findingId);
    else this.expandedIds.add(findingId);
  }

  isExpanded(findingId: string): boolean {
    return this.expandedIds.has(findingId);
  }

  /**
   * Emit {@link openChapter} and set the revise context, so the Edit-mode panel shows an
   * "Addressing: <one-liner>" chip for the chapter. The one-liner is the truncated rationale; findingId
   * links the checklist row. The chip's "back to findings" action clears it.
   */
  onAnchorClick(anchor: ChapterAnchor, finding: BookFinding): void {
    const oneLiner = truncateOneLiner(finding.rationale);
    this.reviseContext.set({ findingId: finding.id, oneLiner, chapterId: anchor.chapterId });
    // The evidence excerpt for THIS chapter lets the host try to land on the passage.
    const excerpt = this.excerptForAnchor(anchor, finding);
    this.openChapter.emit({
      ...anchor,
      ...(excerpt ? { excerpt } : {}),
      findingId: finding.id,
    });
  }

  /**
   * The finding's evidence excerpt for the clicked chapter, or '' when it has none. Scoped to that
   * chapter on purpose: a finding can carry evidence from several chapters, and the first excerpt would
   * send the host searching chapter A's text for a sentence in chapter B. Evidence whose chapterId is
   * null (the API contract allows it) matches on chapterOrder.
   */
  private excerptForAnchor(anchor: ChapterAnchor, finding: BookFinding): string {
    const evidence = finding.evidence ?? [];
    const match =
      evidence.find((e) => e.chapterId === anchor.chapterId && !!e.excerpt?.trim()) ??
      evidence.find((e) => e.chapterId == null && e.chapterOrder === anchor.order && !!e.excerpt?.trim());
    return match?.excerpt?.trim() ?? '';
  }

  /**
   * Open one finding from outside the ledger (the per-chapter checklist's "הצג" button, routed through
   * the editor host and the dashboard): expand its detail and scroll its row into view, best-effort.
   * Both filters are cleared first, since a finding hidden behind one would open onto nothing; when a
   * filter was set, {@link filtersClearedNotice} tells the reader why the ledger changed. The hold rule
   * for a row that does not exist yet is {@link settlePendingOpenFinding}'s.
   */
  openFinding(findingId: string): void {
    if (!findingId) return;
    this.filtersClearedNotice = this.dimensionFilter !== null || this.verdictFilter !== null;
    this.dimensionFilter = null;
    this.verdictFilter = null;
    this.pendingOpenFindingId = findingId;
    this.cdr.detectChanges();
    this.settlePendingOpenFinding();
  }

  /**
   * The one place a held open-finding request ends, called from its three triggers: {@link openFinding}
   * and both terminals of {@link loadFindings}. Scrolls the held row into view when it is rendered;
   * otherwise holds the id only while `loading` is true, whatever the ledger holds. An empty or errored
   * ledger is a complete "the row is not here": a `refreshToken` bump re-runs {@link loadFindings}
   * WITHOUT {@link resetView}, so a surviving id would expand and scroll to a finding the reader has
   * long moved past. {@link expandedIds} gains the id only here, once the row exists, so an id that
   * never matches a row leaves no phantom entry.
   */
  private settlePendingOpenFinding(): void {
    const id = this.pendingOpenFindingId;
    if (!id) return;
    let row: Element | null = null;
    try {
      row = this.host.nativeElement.querySelector(`[data-testid="finding-row-${id}"]`);
    } catch {
      // A malformed id would make an invalid selector; treat it as "not found" and drop the request.
      this.pendingOpenFindingId = null;
      return;
    }
    if (!row) {
      // Not rendered. Keep holding ONLY while a fetch is still in flight; once it has ended the row is
      // not coming, so the request is dropped rather than left to ambush a later refresh.
      if (!this.loading) this.pendingOpenFindingId = null;
      return;
    }
    this.pendingOpenFindingId = null;
    this.expandedIds.add(id);
    row.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  /**
   * The number a reader sees for a zero-based `ChapterAnchor.order`. Always through the shared helper,
   * so the chip numbers a chapter the same as the export picker and the spine.
   */
  chapterNumber(order: number): number {
    return chapterDisplayNumber(order);
  }

  /**
   * Run the finding lifecycle: set the status locally, PATCH it, reconcile to the server-returned
   * finding on success, and restore the exact prior status on error (the status is multi-valued, not a
   * one-way accept/dismiss).
   */
  onStatusAction(finding: LedgerFinding, verb: PatchVerb): void {
    if (!this.bookId || finding.patching) return;
    const bookId = this.bookId;
    const lang = this.language;
    const targetStatus = this.statusForVerb(verb);
    // No-op if it is already in the target status (e.g. re-clicking "done" on a done finding).
    if (finding.status === targetStatus) return;

    // Optimistic: capture the prior status, apply the target locally, mark the row in-flight.
    const priorStatus = finding.status;
    finding.status = targetStatus;
    finding.patching = true;
    finding.patchError = false;
    this.cdr.detectChanges();

    // No prior-sub teardown needed: the `finding.patching` early-return above + the template's
    // [disabled]="f.patching" make a second concurrent PATCH for the same finding unreachable, and both
    // terminal handlers delete(finding.id) from the map — so patchSubs never holds an in-flight sub here.
    const sub = this.bookReviewService.patchFindingStatus(bookId, finding.id, verb).subscribe({
      next: (updated: BookFinding) => {
        this.patchSubs.delete(finding.id);
        // Drop a stale response after the user switched books/languages.
        if (this.bookId !== bookId || this.language !== lang) return;
        // Reconcile to the server-returned finding (status is authoritative; carry any server-side field updates).
        finding.status = updated.status;
        if (updated.updatedAt) finding.updatedAt = updated.updatedAt;
        finding.patching = false;
        finding.patchError = false;
        this.cdr.detectChanges();
      },
      error: () => {
        this.patchSubs.delete(finding.id);
        if (this.bookId !== bookId || this.language !== lang) return;
        // Revert to the prior status so the ledger never shows a status the server did not accept.
        finding.status = priorStatus;
        finding.patching = false;
        finding.patchError = true;
        this.cdr.detectChanges();
      },
    });
    this.patchSubs.set(finding.id, sub);
  }

  /** Map the imperative PATCH verb to the resulting FindingStatus (for the optimistic local update). */
  private statusForVerb(verb: PatchVerb): FindingStatus {
    switch (verb) {
      case 'acknowledge':
        return 'acknowledged';
      case 'dismiss':
        return 'dismissed';
      case 'done':
        return 'done';
      case 'open':
        return 'open';
    }
  }

  /** 'rtl' for Hebrew (default), 'ltr' for English. Drives [dir] on the panel. */
  get findingsDir(): 'rtl' | 'ltr' {
    return this.language.toLowerCase().startsWith('en') ? 'ltr' : 'rtl';
  }

  private get langKey(): 'he' | 'en' {
    return this.language.toLowerCase().startsWith('en') ? 'en' : 'he';
  }

  /** Localized dimension label. DRAFT Hebrew - flag for native-speaker review before sign-off. */
  dimensionLabel(dimension: Dimension): string {
    const he: Record<Dimension, string> = {
      plot: 'עלילה',
      character: 'דמויות',
      pacing: 'קצב',
      tone: 'טון',
      theme: 'נושא',
      continuity: 'רציפות',
    };
    const en: Record<Dimension, string> = {
      plot: 'Plot',
      character: 'Character',
      pacing: 'Pacing',
      tone: 'Tone',
      theme: 'Theme',
      continuity: 'Continuity',
    };
    return (this.langKey === 'he' ? he : en)[dimension] ?? dimension;
  }

  /** Localized verdict label. DRAFT Hebrew - flag for native-speaker review before sign-off. */
  verdictLabel(verdict: Verdict): string {
    const he: Record<Verdict, string> = {
      keep: 'לשמר',
      improve: 'לשפר',
      cut: 'להסיר',
    };
    const en: Record<Verdict, string> = {
      keep: 'Keep',
      improve: 'Improve',
      cut: 'Cut',
    };
    return (this.langKey === 'he' ? he : en)[verdict] ?? verdict;
  }

  /** Verdict glyph used as the row icon (decorative; the label carries the meaning for a11y). */
  verdictIcon(verdict: Verdict): string {
    switch (verdict) {
      case 'keep':
        return '✓';
      case 'improve':
        return '◑';
      case 'cut':
        return '✕';
    }
  }

  /** Localized severity label (1 minor / 2 moderate / 3 major). DRAFT Hebrew - flag for native review. */
  severityLabel(severity: number): string {
    const he: Record<number, string> = {
      1: 'חומרה נמוכה',
      2: 'חומרה בינונית',
      3: 'חומרה גבוהה',
    };
    const en: Record<number, string> = {
      1: 'Minor',
      2: 'Moderate',
      3: 'Major',
    };
    const map = this.langKey === 'he' ? he : en;
    return map[severity] ?? '';
  }

  /** Localized holistic score label. DRAFT Hebrew - flag for native-speaker review before sign-off. */
  scoreLabel(score: DimensionScoreLabel): string {
    const he: Record<DimensionScoreLabel, string> = {
      weak: 'חלש',
      mixed: 'מעורב',
      strong: 'חזק',
    };
    const en: Record<DimensionScoreLabel, string> = {
      weak: 'Weak',
      mixed: 'Mixed',
      strong: 'Strong',
    };
    return (this.langKey === 'he' ? he : en)[score] ?? score;
  }

  /** Localized lifecycle status label. DRAFT Hebrew - flag for native-speaker review before sign-off. */
  statusLabel(status: FindingStatus): string {
    const he: Record<FindingStatus, string> = {
      open: 'פתוח',
      acknowledged: 'נצפה',
      dismissed: 'נדחה',
      done: 'טופל',
    };
    const en: Record<FindingStatus, string> = {
      open: 'Open',
      acknowledged: 'Acknowledged',
      dismissed: 'Dismissed',
      done: 'Done',
    };
    return (this.langKey === 'he' ? he : en)[status] ?? status;
  }

  /** Localized static chrome label. DRAFT Hebrew - flag for native-speaker review before sign-off. */
  label(key: string): string {
    const he: Record<string, string> = {
      scorecardTitle2: 'מצב התפתחותי',
      ledgerTitle: 'ממצאים',
      allDimensions: 'כל הממדים',
      allVerdicts: 'הכל',
      clearFilters: 'נקה סינון',
      resolvedGroup: 'טופלו ונדחו',
      empty: 'אין ממצאים לסקירה זו.',
      filteredEmpty: 'אין ממצאים התואמים לסינון.',
      loadError: 'שגיאה בטעינת הממצאים. נסו שוב.',
      loading: 'טוען ממצאים...',
      evidence: 'ראיות',
      suggestedAction: 'פעולה מומלצת',
      chapters: 'פרקים',
      acknowledge: 'סמן כנצפה',
      dismiss: 'דחה',
      done: 'סמן כטופל',
      reopen: 'פתח מחדש',
      patchError: 'עדכון הסטטוס נכשל. נסו שוב.',
      more: 'עוד',
      less: 'פחות',
      // Told rather than silently changed: see openFinding.
      filtersClearedNotice: 'הסינון אופס כדי להציג את הממצא המבוקש.', // DRAFT he - needs native review
    };
    const en: Record<string, string> = {
      scorecardTitle2: 'Developmental health',
      ledgerTitle: 'Findings',
      allDimensions: 'All dimensions',
      allVerdicts: 'All',
      clearFilters: 'Clear filters',
      resolvedGroup: 'Resolved and dismissed',
      empty: 'No findings for this review.',
      filteredEmpty: 'No findings match the current filter.',
      loadError: 'Failed to load findings. Try again.',
      loading: 'Loading findings...',
      evidence: 'Evidence',
      suggestedAction: 'Suggested action',
      chapters: 'Chapters',
      acknowledge: 'Acknowledge',
      dismiss: 'Dismiss',
      done: 'Mark done',
      reopen: 'Reopen',
      patchError: 'Status update failed. Try again.',
      more: 'More',
      less: 'Less',
      filtersClearedNotice: 'Filters were cleared to show the requested finding.',
    };
    const map = this.langKey === 'he' ? he : en;
    return map[key] ?? key;
  }

  /**
   * Map a DimensionScoreLabel to the verdict band name used for coloring.
   * strong -> keep, mixed -> improve, weak -> cut.
   */
  scoreLabelToVerdict(score: DimensionScoreLabel): 'keep' | 'improve' | 'cut' {
    switch (score) {
      case 'strong': return 'keep';
      case 'mixed':  return 'improve';
      case 'weak':   return 'cut';
    }
  }

  /**
   * Map a DimensionScoreLabel to a 0-100 meter fill %.
   * Fixed band per label: strong=80, mixed=50, weak=25.
   */
  scoreLabelToFill(score: DimensionScoreLabel): number {
    switch (score) {
      case 'strong': return 80;
      case 'mixed':  return 50;
      case 'weak':   return 25;
      default:       return 25; // unknown score string treated as weakest band
    }
  }

  /** Total findings count for a scorecard row (keep + improve + cut). */
  scorecardFindingsCount(s: DimensionScore): number {
    return (s.keepCount ?? 0) + (s.improveCount ?? 0) + (s.cutCount ?? 0);
  }

  findingsCountLabel(n: number): string {
    return this.langKey === 'he' ? `${n} ממצאים` : `${n} findings`;
  }

  dimensionsAssessedLabel(n: number): string {
    return this.langKey === 'he' ? `${n} ממדים נבדקו` : `${n} dimensions assessed`;
  }

  /**
   * Overall health score (0-100) derived from all scorecard rows.
   * Average of the per-dimension fill values (strong=80, mixed=50, weak=25).
   * Memoized: recomputed only when `this.scores` changes (see refreshScorecardCache / computeOverallScore).
   */
  get overallScore(): number {
    this.refreshScorecardCache();
    return this._overallScore;
  }

  /**
   * Never returns NaN: a non-finite per-row fill counts as 25 (the weakest band), and a non-finite
   * average falls back to 0.
   */
  private computeOverallScore(rows: DimensionScore[]): number {
    if (rows.length === 0) return 0;
    const sum = rows.reduce(
      (acc, s) => acc + (Number.isFinite(this.scoreLabelToFill(s.score)) ? this.scoreLabelToFill(s.score) : 25),
      0,
    );
    const avg = Math.round(sum / rows.length);
    return Number.isFinite(avg) ? avg : 0;
  }

  /**
   * Overall verdict band for the overall score figure: >=70 keep, >=45 improve, else cut.
   * Memoized: recomputed only when `this.scores` changes (see refreshScorecardCache / computeOverallVerdict).
   */
  get overallVerdict(): 'keep' | 'improve' | 'cut' {
    this.refreshScorecardCache();
    return this._overallVerdict;
  }

  private computeOverallVerdict(s: number): 'keep' | 'improve' | 'cut' {
    if (s >= 70) return 'keep';
    if (s >= 45) return 'improve';
    return 'cut';
  }
}
