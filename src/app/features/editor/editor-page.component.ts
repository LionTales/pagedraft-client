import { CommonModule } from '@angular/common';
import { AfterViewChecked, Component, DoCheck, NgZone, OnInit, OnDestroy, ViewChild } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { ImportHandoffCardComponent } from './import-handoff-card/import-handoff-card.component';
import { ReplaySubject, Subject, merge } from 'rxjs';
import { debounceTime, take, takeUntil } from 'rxjs/operators';
import { DocumentEditorContainerComponent, DocumentEditorContainerModule, ToolbarService } from '@syncfusion/ej2-angular-documenteditor';
import { BookService } from '../../core/services/book.service';
import { ChapterService } from '../../core/services/chapter.service';
import { SceneService } from '../../core/services/scene.service';
import { SyncService } from '../../core/services/sync.service';
import { DocumentVersionService } from '../../core/services/document-version.service';
import { AnalysisService } from '../../core/services/analysis.service';
import { CHAPTER_SCOPED_KINDS, JobRegistryService, TrackedJob } from '../../core/services/job-registry.service';
import { ReviseContextService } from '../../core/services/revise-context.service';
import {
  BookSurfaceFocusRequest,
  BookSurfaceFocusService,
  parseBookSurfaceFocus,
} from '../../core/services/book-surface-focus.service';
import { AmbientChapterService } from '../../core/services/ambient-chapter.service';
import {
  BookDetailDto, ChapterSummaryDto, SceneSummaryDto, SPLIT_BLOCKED_CHAPTER_HAS_NOTES, SplitScenesBlockedDto
} from '../../core/models/book';
import { FindingNavigationTarget } from '../../core/models/book-review';
import { ChapterTreeComponent } from '../chapter-tree/chapter-tree.component';
import { AnalysisPanelComponent } from '../analysis-panel/analysis-panel.component';
import { IssuePanelComponent, ApplyCorrectionEvent } from '../language-engine/issue-panel.component';
import { BookDashboardComponent } from '../book-dashboard/book-dashboard.component';
import { ChapterFindingsChecklistComponent } from './chapter-findings-checklist.component';
import { SegmentedControlComponent, SegmentedOption } from '../../shared/segmented-control/segmented-control.component';
import {
  AnalysisRunDialogComponent,
  RunDialogMinimizeEvent,
} from '../../shared/analysis-run-dialog/analysis-run-dialog.component';
import { flyToActivityCenter } from '../../shared/analysis-run-dialog/minimize-flight';
import { StageSpineComponent } from '../../shared/stage-spine/stage-spine.component';
import { EXPORT_SURFACE_AVAILABLE, StageSpineSignals, emptyStageSpineSignals } from '../../shared/stage-spine/stage-spine.model';
import { AnalysisRunEvent } from '../../core/services/analysis-run-orchestration.service';
import { LanguageIssue } from '../../core/models/language-engine';
import { normalizeTextForAnalysis } from '../../core/utils/normalize-text-for-analysis';
import { EditorTextService } from '../../core/services/editor-text.service';
import { SfdtManipulationService, suggestionBookmarkName, SCROLL_TARGET_BOOKMARK } from '../../core/services/sfdt-manipulation.service';
import { SuggestionAnchorService } from '../../core/services/suggestion-anchor.service';
import { Toolbar as EjToolbar } from '@syncfusion/ej2-navigations';
import { ComboBox } from '@syncfusion/ej2-dropdowns';
import { ColorPicker } from '@syncfusion/ej2-inputs';
import { DropDownButton, SplitButton } from '@syncfusion/ej2-splitbuttons';
import { HighlightColor } from '@syncfusion/ej2-documenteditor';
import { createElement, classList, EventHandler } from '@syncfusion/ej2-base';

/**
 * Reduce a finding's evidence excerpt to the phrase handed to the editor's search fallback.
 *
 * The search only lands when the excerpt is QUOTED from the manuscript. The review engine's
 * `FindingEvidence.excerpt` may be an analyst PARAPHRASE, and then the search misses and the reader lands
 * at the chapter top. Only the API emitting quoted evidence can make it land; do not "fix" the miss here with
 * a fuzzier match, which would land on a coincidence.
 *
 * The trim exists because the last-resort path is Syncfusion's `searchModule.find`, a LITERAL match: a
 * quotation that differs from the manuscript only by framing (a trailing ellipsis, an added quote, a
 * line break the SFDT does not carry) fails whole, while its first words still match on one line.
 *
 * Returns '' when there is nothing usable, which callers read as "no hint, land at the chapter top".
 * Exported so the word count is pinned by a test.
 */
export function excerptSearchPhrase(excerpt: string | null | undefined, maxWords = 12): string {
  let collapsed = (excerpt ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Leading/trailing quotation marks and ellipses are the review's framing, not the author's text.
  // A single pass is order-dependent (an outer ellipsis can hide an inner quote, e.g. '..."she turned'),
  // so loop until a pass changes nothing, re-trimming the whitespace each strip uncovers. A trailing
  // `.`/`,`/`!`/`?` is the author's own punctuation and is never touched: only the quote marks and the
  // `...`/`…` ellipsis are stripped, and only at the edges.
  let previous: string;
  do {
    previous = collapsed;
    collapsed = collapsed
      .replace(/^["'“”‘’«»]+/, '')
      .replace(/^\.{3}|^…/, '')
      .replace(/["'“”‘’«»]+$/, '')
      .replace(/\.{3}$|…$/, '')
      .trim();
  } while (collapsed !== previous);
  if (!collapsed) return '';
  const words = collapsed.split(' ').filter((w) => w.length > 0);
  if (words.length === 0) return '';
  return words.slice(0, maxWords).join(' ');
}

@Component({
  selector: 'app-editor-page',
  standalone: true,
  imports: [
    CommonModule,
    DocumentEditorContainerModule,
    ChapterTreeComponent,
    AnalysisPanelComponent,
    IssuePanelComponent,
    BookDashboardComponent,
    ChapterFindingsChecklistComponent,
    SegmentedControlComponent,
    ImportHandoffCardComponent,
    AnalysisRunDialogComponent,
    StageSpineComponent,
  ],
  providers: [ToolbarService],
  templateUrl: './editor-page.component.html',
  styleUrl: './editor-page.component.scss'
})
export class EditorPageComponent implements OnInit, AfterViewChecked, DoCheck, OnDestroy {
  @ViewChild('docEditor', { static: false })
  docEditor?: DocumentEditorContainerComponent;
  @ViewChild(AnalysisPanelComponent, { static: false })
  analysisPanel?: AnalysisPanelComponent;
  /**
   * The run-progress dialog. Unlike the analysis panel it is mounted UNCONDITIONALLY, so this is
   * resolved from the first change-detection pass onward. READ-ONLY from here: the context reconcile in
   * {@link ngDoCheck} asks it for its public `state` and never writes any of its internals.
   */
  @ViewChild(AnalysisRunDialogComponent, { static: false })
  runDialog?: AnalysisRunDialogComponent;
  /** Reference to the mounted dashboard so the checklist "View" action can select the Findings tab. */
  @ViewChild(BookDashboardComponent, { static: false })
  dashboardComp?: BookDashboardComponent;

  book: BookDetailDto | null = null;
  selectedChapterId: string | null = null;
  selectedSceneId: string | null = null;
  bookId: string | null = null;
  expandedChapterIds: string[] = [];
  scenesByChapter: Record<string, SceneSummaryDto[]> = {};
  private destroy$ = new Subject<void>();
  private contentChanged$ = new Subject<void>();
  /** Current document plain text for analysis panel (Proofread diff, Line Edit offset). */
  currentDocumentPlainText = '';
  /** Chapter/scene the current document content belongs to; set when document is loaded so panel can safely restore highlights. */
  documentOwnerChapterId: string | null = null;
  documentOwnerSceneId: string | null = null;
  isSaving = false;
  hasPendingChanges = false;
  /**
   * ReviewPanel mode: the right panel exposes TWO modes via a SegmentedControl - 'edit' (per-chapter
   * Edit help: the analysis panel + the Language sub-view) and 'review' (whole-book developmental
   * review: the book dashboard). The Language panel is a secondary sub-view of Edit help.
   */
  reviewMode: 'edit' | 'review' = 'edit';

  /**
   * True when the editor was reached by navigating FROM the import page (the `imported=1` query param
   * plus router nav state). Shows the guided handoff card in the Review panel. Cleared when the user
   * clicks "Start review" (keeps review mode) or "Just let me edit" (switches to edit mode). False after
   * a refresh, which carries no nav state.
   */
  showHandoffCard = false;

  /** Chapter count from router state (set by import-page confirm); null after refresh (not in state). */
  importedChapters: number | null = null;
  /** Word total from router state; null after refresh. */
  importedWords: number | null = null;
  /** Part count from router state; null after refresh. */
  importedParts: number | null = null;
  /** Secondary view within Edit-help mode: 'analysis' (per-chapter analysis) or 'language' (language engine). */
  editHelpView: 'analysis' | 'language' = 'analysis';
  /** Whether the ReviewPanel is open; the header close button hides it so the canvas gets full width. */
  reviewPanelOpen = true;
  /**
   * Focus mode: a distraction-light writing mode that collapses BOTH side zones (the left
   * chapter tree and the right ReviewPanel) so the center writing canvas is centered and gets the
   * full width. Persisted in component state only (no backend); toggling back restores the panels to
   * the state they were in before focus was entered.
   */
  focusMode = false;
  /** ReviewPanel open-state remembered when entering focus mode, so exiting restores it exactly. */
  private reviewPanelOpenBeforeFocus = true;

  // A whole-book build stays visible while the dashboard is unmounted as the `running` state of the
  // COMPACT stage spine, shown exactly when the full spine is off screen (the crossed matrix on
  // {@link fullSpineVisible}). It survives unmount, is book-scoped, and reattaches once per load. It reads
  // the job registry PER KIND, not as one "something is running" flag: a briefs build and a review build
  // are different stages, and one flag would light a stage that is not running.

  /** The compact spine's signals. A FIELD so the spine gets a stable identity per real change. */
  spineSignals: StageSpineSignals = emptyStageSpineSignals();
  /** The registry's latest active-job snapshot. Filtered by the CURRENT bookId at derivation time, which
   *  is the wrong-book guard: a job for book A cannot light book B because it is never selected. */
  private activeJobsSnapshot: TrackedJob[] = [];

  /** Default right-panel width (px), wide enough for the scorecard to fit out of the box. */
  static readonly REVIEW_PANEL_DEFAULT_WIDTH = 380;
  /** Min clamp for the resizable right panel (px). */
  static readonly REVIEW_PANEL_MIN_WIDTH = 300;
  /**
   * The panel's width ceiling FLOOR (px) - the smallest the ceiling is ever allowed to be, not the
   * ceiling itself.
   *
   * The effective ceiling is `max(640, round(window.innerWidth / 2))`: half the viewport on a big screen,
   * 640 on anything up to 1280px wide. It is named after `innerWidth`, not CSS "50vw", so no stylesheet
   * `max-width: 50vw` rule becomes a second, diverging owner of it. Read the ceiling through
   * {@link reviewPanelMaxWidth} (the public getter), never this constant.
   */
  static readonly REVIEW_PANEL_MAX_WIDTH = 640;
  private static readonly REVIEW_PANEL_WIDTH_KEY = 'pd.reviewPanelWidth';
  /** Current right-panel width in px; bound to the grid via the --review-panel-width custom property. */
  reviewPanelWidth = EditorPageComponent.REVIEW_PANEL_DEFAULT_WIDTH;
  /**
   * The width ceiling for THIS viewport: `max(640, round(window.innerWidth / 2))`, computed on every
   * read rather than cached, so a drag, a keyboard jump and a window resize all clamp against the same
   * live number. Named after `innerWidth`, not CSS `50vw` - see {@link REVIEW_PANEL_MAX_WIDTH}.
   * Falls back to the 640 floor when there is no window to measure (SSR / a detached test host).
   */
  private static effectiveReviewPanelMaxWidth(): number {
    const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 0;
    const half = Number.isFinite(viewportWidth) ? Math.round(viewportWidth / 2) : 0;
    return Math.max(EditorPageComponent.REVIEW_PANEL_MAX_WIDTH, half);
  }

  /** Template-readable clamp bounds (statics are not accessible from the template). */
  get reviewPanelMinWidth(): number { return EditorPageComponent.REVIEW_PANEL_MIN_WIDTH; }
  get reviewPanelMaxWidth(): number { return EditorPageComponent.effectiveReviewPanelMaxWidth(); }
  /** True while a resize drag is in progress; drives a class that suppresses text selection during drag. */
  isResizingReviewPanel = false;
  /** Drag state captured on pointerdown; null when not dragging. */
  private resizeDrag: { pointerId: number; startX: number; startWidth: number; handle: HTMLElement } | null = null;
  /**
   * True while a deferred `documentEditor.resize()` is already scheduled, which is what coalesces a held
   * arrow key (and any burst of width changes) down to a single relayout. See
   * {@link notifyEditorFrameResize}.
   */
  private editorFrameResizePending = false;
  /** Pending rAF for the coalesced window-resize re-clamp; see {@link onWindowResizeEvent}. */
  private windowResizeFrame: number | null = null;

  // The run-progress dialog reads its percent from JobRegistryService, like the in-panel indicator and
  // the Activity Center, so one job cannot show different percentages; never re-derive it from the
  // `'progress'` events. While the run is live it is modal (page behind inert, focus trapped); its
  // terminal card does not block.

  /**
   * Whether the run-progress dialog is showing. Two-way bound, so the dialog flips it false when the user
   * minimizes or closes it. This is NOT a "run is in flight" flag: the terminal card stays up until the
   * user dismisses it, the unit on screen changes ({@link ngDoCheck}), or the dialog drops a result.
   */
  runDialogOpen = false;

  /** Replay buffer size for {@link runEvents$}. See the field doc for why replay is needed at all. */
  private static readonly RUN_EVENT_REPLAY = 32;

  /**
   * The CURRENT run's event stream, re-created per run.
   *
   * A ReplaySubject rather than a plain Subject because the streaming path pushes its initial status
   * SYNCHRONOUSLY, inside the same call stack as `analysisStarted`, i.e. before Angular's next change
   * detection pass has handed the new stream to the dialog. Without replay that first message would be
   * dropped and state (a) would render its generic fallback. The buffer only ever has to survive one tick.
   *
   * Re-creating it per run is ALSO the dialog's run boundary: its ngOnChanges resets the state machine
   * when `runEvents` changes while open, so starting a second run while a previous terminal card is still
   * on screen restarts cleanly instead of inheriting the finished run's latched state.
   */
  runEvents$: ReplaySubject<AnalysisRunEvent> | null = null;

  /** Analysis type of the current run; titles the dialog until a tracked job supplies its own title. */
  runDialogAnalysisType = '';

  /**
   * The (bookId, chapterId, sceneId) triple as of the previous change-detection pass. `null` until
   * the first pass, which only records a baseline. See {@link ngDoCheck} for why this is the key.
   */
  private lastRunDialogContext: { bookId: string | null; chapterId: string | null; sceneId: string | null } | null = null;

  /**
   * Bumped by the two sites that change a chapter's order or title IN PLACE (the SignalR reorder handler
   * and {@link renameChapter}), so {@link publishAmbientChapter}'s key stays cheap comparisons instead of
   * hashing the list each pass. Other writers replace the ARRAY, which a reference comparison catches.
   * A new in-place mutation of order or title must bump this, or the drawer names a stale chapter.
   */
  private chapterListRevision = 0;

  /** A book refetch is in flight, so a second asker waits for it instead of racing it. */
  private bookRefreshInFlight = false;
  /**
   * Somebody asked for a refresh while one was in flight. Runs once when that one lands; dropped if it
   * fails or the route has moved to another book.
   */
  private bookRefreshQueued = false;

  /**
   * The last ambient snapshot published, kept as its own key so a re-render publishes nothing. See
   * {@link publishAmbientChapter}.
   */
  private lastAmbientKey: {
    bookId: string | null;
    chapterId: string | null;
    reviewMode: 'edit' | 'review';
    chapters: ChapterSummaryDto[] | null;
    chapterCount: number;
    revision: number;
  } | null = null;

  /** Used for editor-shell dir attribute (e.g. 'rtl' for Hebrew). */
  get editorDirection(): string {
    const lang = this.book?.language?.toLowerCase();
    return lang === 'he' || lang === 'ar' || !lang ? 'rtl' : 'ltr';
  }
  /** Syncfusion DocumentEditor locale/culture; must match book language for correct RTL punctuation and UI. */
  get editorCulture(): string {
    const lang = this.book?.language?.toLowerCase();
    return lang === 'he' || lang === 'ar' ? 'he' : 'en';
  }

  /** True when the panel chrome should localize to Hebrew (default) vs English (English book). */
  get reviewPanelIsHebrew(): boolean {
    return !(this.book?.language ?? '').toLowerCase().startsWith('en');
  }

  /** Logical direction for the ReviewPanel chrome; follows the book language so en books render ltr. */
  get reviewPanelDir(): 'rtl' | 'ltr' {
    return this.reviewPanelIsHebrew ? 'rtl' : 'ltr';
  }

  /** Localized "Assistant" header title. */
  get reviewPanelTitle(): string {
    return this.reviewPanelIsHebrew ? 'עוזר' : 'Assistant';
  }

  /** Localized "Chapters" sidebar header (book-scoped: Hebrew default, English for en books). */
  get chaptersHeaderLabel(): string {
    return this.reviewPanelIsHebrew ? 'פרקים' : 'Chapters';
  }

  /** Localized "Import DOCX" sidebar action (book-scoped). */
  get importDocxLabel(): string {
    return this.reviewPanelIsHebrew ? 'ייבוא DOCX' : 'Import DOCX';
  }

  /** Localized document-save status text shown in the editor toolbar (book-scoped). */
  get saveStatusLabel(): string {
    const he = this.reviewPanelIsHebrew;
    if (this.isSaving) return he ? 'שומר…' : 'Saving…';
    if (this.hasPendingChanges) return he ? 'שינויים ממתינים לשמירה' : 'Changes pending save';
    return he ? 'כל השינויים נשמרו' : 'All changes saved';
  }

  /** Localized "Save" toolbar button (book-scoped). */
  get saveButtonLabel(): string {
    return this.reviewPanelIsHebrew ? 'שמור' : 'Save';
  }

  /** Localized "Back to books" toolbar button (book-scoped). */
  get backToBooksLabel(): string {
    return this.reviewPanelIsHebrew ? 'חזרה לספרים' : 'Back to books';
  }

  /** Localized "Scene" scope badge shown beside the save status when a scene is selected. */
  get sceneBadgeLabel(): string {
    return this.reviewPanelIsHebrew ? 'סצנה' : 'Scene';
  }

  /** Localized tooltip for the selection-direction toolbar buttons. */
  get rtlDirectionTitle(): string {
    return this.reviewPanelIsHebrew ? 'מימין לשמאל (RTL)' : 'Right-to-left (RTL)';
  }

  get ltrDirectionTitle(): string {
    return this.reviewPanelIsHebrew ? 'משמאל לימין (LTR)' : 'Left-to-right (LTR)';
  }

  /** Localized main-pane empty state ("no chapter/scene selected"). */
  get editorEmptyStateLabel(): string {
    return this.reviewPanelIsHebrew
      ? 'בחרו פרק או סצנה מסרגל הצד.'
      : 'Select a chapter or scene from the sidebar.';
  }

  /**
   * The two SegmentedControl options (Edit help / Book review), already localized. Count badges are
   * intentionally omitted: deriving live pending-edit / findings counts would require new outputs from
   * the analysis panel and dashboard, which couples into the proven orchestration. The shared
   * SegmentedControl renders a badge only when `count` is set, so leaving it unset is the no-risk default.
   *
   * Cached as a field to avoid allocating a fresh array every change-detection cycle. Rebuilt by
   * {@link rebuildReviewModeOptions} wherever a book payload is assigned to {@link book}, so a language
   * flip (he to en or vice-versa) always produces fresh, correctly-localized labels.
   */
  reviewModeOptions: SegmentedOption[] = this.buildReviewModeOptions();

  /** Build the localized segment option list from the current {@link reviewPanelIsHebrew} state. */
  private buildReviewModeOptions(): SegmentedOption[] {
    const he = this.reviewPanelIsHebrew;
    return [
      { value: 'edit', label: he ? 'עזרת עריכה' : 'Edit help' },
      { value: 'review', label: he ? 'סקירת ספר' : 'Book review' },
    ];
  }

  /** Refresh the cached option list after the book (and therefore its language) changes. */
  private rebuildReviewModeOptions(): void {
    this.reviewModeOptions = this.buildReviewModeOptions();
  }

  /**
   * "Start review" clicked on the handoff card. The card has already handled the summary build
   * (consent is the click itself) and emits whether it started one or not. Dismiss the card and stay in Book review mode so the
   * dashboard / Stage-1 panel is visible immediately.
   */
  onHandoffStartReview(): void {
    this.showHandoffCard = false;
    this.reviewMode = 'review';
  }

  /**
   * "Just let me edit" clicked on the handoff card. Non-blocking escape hatch: dismiss
   * the card and switch to Edit help mode. No build is triggered.
   */
  onHandoffEditMode(): void {
    this.showHandoffCard = false;
    this.reviewMode = 'edit';
  }

  /**
   * Typed handler for the SegmentedControl valueChange output.
   * Validates the raw `string` emitted by the control before assigning it to the
   * narrowly-typed `reviewMode` field so `@if (reviewMode === 'review')` branches remain
   * type-safe, without touching SegmentedControlComponent's public `value: string` contract.
   */
  onReviewModeChange(value: string): void {
    if (value === 'edit' || value === 'review') {
      this.reviewMode = value;
      // No reconcile needed: the "review running" affordance is derived from the page-lifetime
      // `jobRegistry.activeJobs$` subscription in {@link ngOnInit}, independent of the dashboard's mount.
    }
  }

  /**
   * The per-chapter findings checklist emitted switchToReview ("View" on a finding, or "Back to
   * findings"). Switch to review mode AND land the dashboard on the Findings sub-tab rather than the
   * last active one, selected from outside via the ViewChild.
   */
  onChecklistSwitchToReview(findingId?: string | null): void {
    this.onReviewModeChange('review');
    if (this.dashboardComp) {
      this.dashboardComp.reviewTab = 'findings';
    }
    // "הצג" names ONE finding in a ledger behind the mode switch just requested; the dashboard is
    // `@if`-mounted, so `dashboardComp` is often still undefined here (hence the best-effort `if` above).
    // HOLD the id for {@link ngAfterViewChecked} to publish, as `pendingSurfaceFocus` is.
    this.pendingOpenFindingId = findingId ?? null;
  }

  /**
   * A finding waiting for the dashboard to exist so it can be opened in the ledger. Null when nothing
   * is waiting.
   *
   * Dropped on a mode change back to Edit (by {@link drainPendingOpenFinding}, which re-reads the mode
   * on every checked pass), on a book change and on teardown (both by
   * {@link clearPendingNavigationIntents}): the same three triggers as `pendingSurfaceFocus`. This page
   * survives a book switch in place, so a held id must not reach the NEXT book's ledger, where
   * `openFinding` would clear that book's filters for an id it does not carry.
   */
  private pendingOpenFindingId: string | null = null;

  /**
   * Publish a held open-finding request once the dashboard has mounted.
   *
   * Same shape as {@link ngAfterViewChecked}'s surface-focus drain, timer included: honouring the request
   * mutates the dashboard's view state, and doing that inside the pass that just checked it throws
   * ExpressionChangedAfterChecked. The mode is re-read here rather than hung off the mode writers, for
   * the reason given on ngAfterViewChecked.
   */
  private drainPendingOpenFinding(): void {
    const id = this.pendingOpenFindingId;
    if (!id) return;
    if (this.reviewMode !== 'review') {
      this.pendingOpenFindingId = null;
      return;
    }
    const dash = this.dashboardComp;
    if (!dash) return;
    this.pendingOpenFindingId = null;
    setTimeout(() => dash.openFinding(id));
  }

  /**
   * Raised when a Linguistic result says its book-wide writing style is missing or out of date and the
   * reader asks to fix it. That build lives on the book dashboard, so this switches to Book review and
   * bumps the token the dashboard passes to its style-baseline row, which scrolls itself into view. The
   * editor owns the mode switch, so the pointer resolves in exactly one place.
   */
  focusBaselineToken = 0;

  onOpenStyleBaselineHome(): void {
    this.onReviewModeChange('review');
    this.focusBaselineToken++;
  }

  /**
   * The scope pill's ENTIRE statement, in one string, over three edit-mode states: no chapter resolved,
   * chapter, chapter and scene. A scene selection is named as a scene, never as a chapter. The chapter
   * axis reads {@link resolvedScopeChapter}, shared with {@link reviewContextLabel}, so the pill and its
   * sibling label cannot disagree. When nothing resolves the pill NAMES THE ABSENCE rather than hiding:
   * it is the strip's only scope statement, and a missing one reads as "scope unchanged".
   *
   * The SCENE axis is not shared: this branches on the raw `selectedSceneId`, while reviewContextLabel
   * resolves it against `scenesByChapter`, so a scene id missing from the loaded list still reads as a
   * scene here. The delete, clear-all, hub-event and reconcile paths null `selectedSceneId` when its scene
   * is gone; {@link onSplitScenes} replaces the list without doing so. Do not fall back to "This chapter"
   * there: the editor may still show that scene's content.
   */
  get reviewScopeStatement(): string {
    const he = this.reviewPanelIsHebrew;
    if (this.reviewMode === 'review') {
      return he ? 'כל הספר · ניתוח התפתחותי' : 'Whole book · developmental';
    }
    if (!this.resolvedScopeChapter) {
      return he ? 'לא נבחרה יחידה' : 'No unit selected'; // DRAFT he - needs native review
    }
    return this.selectedSceneId
      ? (he ? 'סצנה נוכחית' : 'This scene') // DRAFT he - needs native review
      : (he ? 'פרק נוכחי' : 'This chapter');
  }

  /**
   * The SINGLE chapter resolution behind the context strip: {@link reviewScopeStatement} (the pill) and
   * {@link reviewContextLabel} (the label beside it) must answer "is there a chapter?" from one place or
   * they contradict each other. `undefined` means no chapter resolves: none is selected, or the selected
   * id matches nothing in the loaded book (mid-load, or a stale id).
   */
  private get resolvedScopeChapter(): ChapterSummaryDto | undefined {
    return this.book?.chapters?.find(c => c.id === this.selectedChapterId);
  }

  /**
   * Context label under the segmented control: in edit mode the current chapter/scene title, in review
   * mode the book title. Falls back to a localized hint when nothing is selected.
   */
  get reviewContextLabel(): string {
    const he = this.reviewPanelIsHebrew;
    if (this.reviewMode === 'review') {
      return this.book?.title || (he ? 'הספר כולו' : 'The whole book');
    }
    const chapter = this.resolvedScopeChapter;
    if (!chapter) {
      return he ? 'בחר פרק' : 'Select a chapter';
    }
    if (this.selectedSceneId) {
      const scenes = this.scenesByChapter[chapter.id] ?? [];
      const scene = scenes.find(s => s.id === this.selectedSceneId);
      const sceneLabel = scene?.title || (he ? 'סצנה' : 'Scene');
      const chapterLabel = chapter.title || (he ? 'ללא כותרת' : 'Untitled'); // DRAFT he - needs native review
      return `${chapterLabel} · ${sceneLabel}`;
    }
    return chapter.title || (he ? 'ללא כותרת' : 'Untitled'); // DRAFT he - needs native review
  }

  /** Localized labels for the Edit-help secondary sub-view toggle (analysis vs language engine). */
  editHelpViewLabel(view: 'analysis' | 'language'): string {
    const he = this.reviewPanelIsHebrew;
    return view === 'analysis'
      ? (he ? 'ניתוח' : 'Analysis')
      : (he ? 'שפה' : 'Language');
  }

  /** Localized "close panel" aria/title. */
  get reviewPanelCloseLabel(): string {
    return this.reviewPanelIsHebrew ? 'סגור' : 'Close';
  }

  /**
   * Whether the FULL spine is on screen right now. This getter is the single authority for that question,
   * and it is one HALF of a partition: {@link compactSpineInStatusBar} and {@link compactSpineInEmptyPane}
   * split its negation on `selectedChapterId`, so the three mounts are mutually exclusive AND exhaustive -
   * exactly one spine is on screen in every reachable state, never two and never none.
   *
   * The matrix below CROSSES the template guards (not intent) over the four inputs that gate them: panel
   * open, focus mode, what the panel body shows (the import handoff card counts as "not review"), and
   * whether a chapter is selected. The status-bar mount sits inside the `@if (selectedChapterId)` editor
   * shell.
   *
   * | panel  | focus | panel body                  | chapter | spine on screen             |
   * |--------|-------|-----------------------------|---------|-----------------------------|
   * | open   | off   | review, book loaded         | yes     | FULL, in the dashboard      |
   * | open   | off   | review, book loaded         | no      | FULL, in the dashboard      |
   * | open   | off   | review, book NOT yet loaded | yes     | compact, editor status bar  |
   * | open   | off   | review, book NOT yet loaded | no      | compact, empty writing pane |
   * | open   | off   | Edit help                   | yes     | compact, editor status bar  |
   * | open   | off   | Edit help                   | no      | compact, empty writing pane |
   * | open   | off   | import handoff card         | yes     | compact, editor status bar  |
   * | open   | off   | import handoff card         | no      | compact, empty writing pane |
   * | closed | off   | (reopen zone)               | yes     | compact, editor status bar  |
   * | closed | off   | (reopen zone)               | no      | compact, empty writing pane |
   * | either | ON    | (both side zones hidden)    | yes     | compact, editor status bar  |
   * | either | ON    | (both side zones hidden)    | no      | compact, empty writing pane |
   *
   * The "no chapter" rows hold before the book payload lands and on a book with no chapters: once the
   * payload lands, ngOnInit selects the first chapter.
   *
   * Focus mode hiding the FULL spine is intended: focus collapses BOTH side zones, and the compact spine
   * in the writing column is the surface that remains.
   */
  get fullSpineVisible(): boolean {
    return this.reviewPanelOpen
      && !this.focusMode
      && !this.showHandoffCard
      && this.reviewMode === 'review'
      && !!this.bookId
      && !!this.book;
  }

  /**
   * Whether the COMPACT spine is on screen right now. The exact negation of {@link fullSpineVisible}, so
   * "a spine is always on screen" is true by construction rather than by two guards that agree today.
   * The template never reads this directly - it reads the two placements below, which partition it.
   */
  get compactSpineVisible(): boolean {
    return !this.fullSpineVisible;
  }

  /**
   * Compact spine placement A: the editor status bar, which only exists when a chapter is open (that bar
   * lives inside the editor shell). Mutually exclusive with {@link compactSpineInEmptyPane} by the
   * `selectedChapterId` split, so the running signal still lives in exactly ONE place on this route.
   */
  get compactSpineInStatusBar(): boolean {
    return this.compactSpineVisible && !!this.selectedChapterId;
  }

  /**
   * Compact spine placement B: the empty writing pane shown when no chapter is open. It is mounted here,
   * not in the reopen zone (which needs the panel CLOSED), because the writing pane is present in every
   * no-chapter state, panel open or focus mode included.
   */
  get compactSpineInEmptyPane(): boolean {
    return this.compactSpineVisible && !this.selectedChapterId;
  }

  /**
   * Rebuild {@link spineSignals} from payloads this page ALREADY holds: the loaded book's chapter list and
   * the registry's active jobs. Nothing is fetched for the spine.
   *
   * The two book-level statuses are deliberately `null` here. This page does not hold them - the book
   * dashboard's status rows do - and a compact widget must not fetch them. The compact density renders
   * those two stages as "not known here" unless a tracked build raises one to `running`, which is the
   * signal this route must not lose.
   */
  private rebuildSpineSignals(): void {
    const jobs = this.activeJobsSnapshot.filter(j => j.bookId === this.bookId);
    const chapters = this.book?.chapters ?? null;
    // Chapter-scoped breakdown: the explicit allowlist (twin of book-dashboard's watchRunningChapters),
    // not every job that happens to carry a chapterId.
    const runningChapterIds = new Set(
      jobs.filter(j => CHAPTER_SCOPED_KINDS.has(j.kind) && j.chapterId).map(j => j.chapterId as string),
    );
    this.spineSignals = {
      chapters: chapters
        ? chapters
            .slice()
            .sort((a, b) => a.order - b.order)
            .map(c => ({
              chapterId: c.id,
              title: c.title,
              order: c.order,
              running: runningChapterIds.has(c.id),
            }))
        : null,
      chapterCount: chapters ? chapters.length : null,
      chaptersWithText: chapters ? chapters.filter(c => c.wordCount > 0).length : null,
      // Stage 5 reads the EXPORTER's own count off the book payload, never a word count. `?? null` is
      // "the server did not say", rendered as unknown rather than empty. {@link refreshBook} keeps the
      // payload current on the hub events ngOnInit subscribes, which omit a remote chapter delete.
      chaptersExportable: chapters ? (this.book?.exportableChapterCount ?? null) : null,
      summary: null,
      review: null,
      summaryRunning: jobs.some(j => j.kind === 'summary'),
      reviewRunning: jobs.some(j => j.kind === 'review'),
      exportSurfaceAvailable: EXPORT_SURFACE_AVAILABLE,
    };
  }

  /** Close the ReviewPanel (header ✕). The registry-derived affordance is unaffected by mount state. */
  closeReviewPanel(): void {
    this.reviewPanelOpen = false;
  }

  /** Reopen the ReviewPanel (collapsed reopen button). The registry-derived affordance is unaffected by mount state. */
  openReviewPanel(): void {
    this.reviewPanelOpen = true;
  }

  // The two `focus` deep-link one-shots below have DIFFERENT reset rules; do not unify them:
  //  - A DASHBOARD focus ({@link pendingSurfaceFocus}) is dropped by a book switch, teardown AND a switch
  //    back to Edit mode: the dashboard is mounted only in Review mode, and Edit means "not that".
  //  - A CHAPTER focus ({@link pendingChapterFocusOrder}) is dropped by a book switch and teardown ONLY.
  //    {@link consumeSurfaceFocus} does not force Review mode for a chapter, so Edit mode is where it lands.
  // The book-switch rule lives in {@link reconcilePendingFocusWithBook}, keyed on {@link pendingFocusBookId}
  // rather than on any id change - see the comment there for why.

  /**
   * A chapter focus that arrived before the book's chapter list did. Applied by the load, then cleared.
   * Null means nothing is waiting. Reset: book switch + teardown only (see the block comment above).
   */
  private pendingChapterFocusOrder: number | null = null;

  /**
   * The book a held focus was raised FOR, stamped at {@link consumeSurfaceFocus} time.
   *
   * `null` means the request was raised before this page knew its book id at all, which is the ordinary
   * COLD DEEP LINK: `ngOnInit` subscribes to `queryParams` before `route.params`, so on a fresh
   * navigation into `?focus=...` the chip is consumed while `bookId` is still null. The first load
   * therefore ADOPTS a null stamp rather than treating null-to-id as a switch; a blanket "any book id
   * change drops the pending" rule would discard the request on the exact path it was written for.
   */
  private pendingFocusBookId: string | null = null;

  /**
   * Bring the surface a citation chip named into view.
   *
   * The param is stripped first, as `imported=1` is: a sticky param re-forces its effect on every refresh
   * and overrides a later choice. A `replaceUrl` merge keeps every other param and adds no history entry,
   * so Back still goes where the author came from.
   *
   * The dashboard is reached through {@link BookSurfaceFocusService} rather than through the
   * `@ViewChild`, because the dashboard is `@if`-mounted behind the state this method is in the middle
   * of setting: at the moment of the call the ViewChild is very often still undefined.
   */
  private consumeSurfaceFocus(request: BookSurfaceFocusRequest): void {
    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { focus: null, chapter: null },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });

    // Stamp the book BEFORE either branch can hold anything, and unconditionally, so the stamp never
    // describes an older request than the one in hand.
    this.pendingFocusBookId = this.bookId;

    if (request.target === 'chapter') {
      // A chapter's TEXT is the editor's, not the dashboard's, so this one never leaves this component
      // and deliberately does NOT force review mode: the author asked to see the writing.
      this.focusChapterByOrder(request.chapterOrder ?? null);
      return;
    }

    this.reviewPanelOpen = true;
    this.focusMode = false;
    this.onReviewModeChange('review');
    // HELD, not published now: the dashboard is `@if`-mounted behind the state just set and has not
    // subscribed yet. A `setTimeout` is not enough (it can fire before the mount and reach nobody);
    // {@link ngAfterViewChecked} publishes it once the dashboard is actually there.
    this.pendingSurfaceFocus = request;
  }

  /**
   * A focus request waiting for the dashboard to exist. Null when nothing is waiting.
   * Reset: book switch + teardown + a switch back to Edit mode (see the block comment above).
   */
  private pendingSurfaceFocus: BookSurfaceFocusRequest | null = null;

  /**
   * Publish a held focus request as soon as the dashboard has mounted - or DROP it if the author has
   * meanwhile said they no longer want to look at the dashboard.
   *
   * A child's `ngOnInit` runs before its parent's `ngAfterViewChecked`, so by the time this sees
   * `dashboardComp` the dashboard has already subscribed. The request still goes out on a timer rather
   * than inline, because handling it mutates the dashboard's own view state and doing that inside the
   * change-detection pass that just checked it is the classic ExpressionChangedAfterChecked.
   *
   * The mode drop reads the `reviewMode` VALUE here rather than hanging off its several writers, so a new
   * writer cannot be missed. `consumeSurfaceFocus` sets Review mode just before holding, so anything else
   * here means the author switched back. NOT drop triggers, although each unmounts the dashboard (see
   * {@link fullSpineVisible}): a closed panel, focus mode, the handoff card, a book still loading. None
   * changes WHAT the author wants to see; only going back to Edit does.
   */
  ngAfterViewChecked(): void {
    // A second, independent hold drains here for the same reason.
    this.drainPendingOpenFinding();
    const request = this.pendingSurfaceFocus;
    if (!request) return;
    if (this.reviewMode !== 'review') {
      this.pendingSurfaceFocus = null;
      return;
    }
    if (!this.dashboardComp) return;
    this.pendingSurfaceFocus = null;
    setTimeout(() => this.surfaceFocus.request(request));
  }

  /**
   * Drop held intents that belong to the book the author just left. Called ONLY on a real book id change.
   *
   * For the two focus one-shots the stamp decides, not the change: a focus raised before any id was known
   * ({@link pendingFocusBookId} null) is ADOPTED by the first load, because that is the cold `?focus=...`
   * deep link (query params are consumed before `route.params` emits); a blanket id-change reset would
   * drop exactly that case. A focus is a gesture about one book; the two differ in their mode rules only.
   *
   * The two navigation one-shots share the book rule but are dropped unconditionally: neither can be armed
   * before a book id is known (both need a rendered in-book surface to click).
   */
  private reconcilePendingFocusWithBook(newBookId: string | null): void {
    this.clearPendingNavigationIntents();
    if (this.pendingSurfaceFocus === null && this.pendingChapterFocusOrder === null) {
      this.pendingFocusBookId = newBookId;
      return;
    }
    if (this.pendingFocusBookId !== null && this.pendingFocusBookId !== newBookId) {
      this.pendingSurfaceFocus = null;
      this.pendingChapterFocusOrder = null;
    }
    this.pendingFocusBookId = newBookId;
  }

  /**
   * Open the chapter at a 0-BASED order (the order the citation ref carries).
   *
   * By order is safe here, unlike in {@link onOpenChapterFromDashboard} (whose persisted anchor can
   * predate a reorder or delete): this order was produced by the server for THIS answer from the same
   * chapter table. If no chapter carries it, this does nothing rather than opening a neighbour.
   */
  private focusChapterByOrder(order: number | null): void {
    if (order === null) return;
    if (!this.book) {
      this.pendingChapterFocusOrder = order;
      return;
    }
    const chapter = this.book.chapters.find(c => c.order === order);
    if (chapter) this.selectChapter(chapter);
  }

  /** Localized label for the focus-mode toggle button (he default). */
  get focusModeLabel(): string {
    const he = this.reviewPanelIsHebrew;
    return this.focusMode
      ? (he ? 'יציאה ממיקוד' : 'Exit focus')
      : (he ? 'מיקוד' : 'Focus');
  }

  /**
   * Toggle distraction-light focus mode. Entering remembers the ReviewPanel open-state and collapses
   * both side zones; exiting restores the panel to exactly how it was.
   *
   * Width handling (see {@link applyFocusFit}): entering focus widens the writing frame, so we fit the
   * page to that width (no horizontal scroll); exiting restores the natural 100% zoom. This is deferred
   * one macro-task so Angular has applied the `.editor-layout--focus` class and the shell has its new
   * width before Syncfusion re-measures.
   */
  toggleFocusMode(): void {
    if (!this.focusMode) {
      this.reviewPanelOpenBeforeFocus = this.reviewPanelOpen;
      this.focusMode = true;
      this.reviewPanelOpen = false;
    } else {
      this.focusMode = false;
      this.reviewPanelOpen = this.reviewPanelOpenBeforeFocus;
    }
    // Nothing to reconcile: the running signal (the compact stage spine beside this toggle) is derived from
    // the job registry, which tracks the build whether or not the dashboard is mounted.
    setTimeout(() => this.applyFocusFit(), 0);
  }

  /**
   * Keep the document page fitting the writing frame WITHOUT ever shrinking it to an unreadable size.
   *
   * - FOCUS mode: the shell is widened to ~a full page, so `fitPage('FitPageWidth')` zooms the page to
   *   fill that width and eliminates the horizontal scrollbar (the Syncfusion RTL viewer otherwise lays
   *   out a much wider content box than the page). We `resize()` FIRST so Syncfusion picks up the new
   *   container width before computing the fit.
   * - NORMAL mode: we deliberately DO NOT fit-to-width. With the side panels open the center column can
   *   be ~460px, and fitting a Letter/A4 page to that zooms it down to ~40% (unreadable). So we keep the
   *   natural 100% zoom (a narrow pane just scrolls).
   *
   * Called (deferred) on focus toggle, on each document load (open() resets the zoom to 100%), and on
   * editor creation. No-ops safely when Syncfusion is not ready.
   */
  private applyFocusFit(): void {
    const ed = this.docEditor?.documentEditor;
    if (!ed) return;
    try {
      ed.resize();
      if (this.focusMode) {
        ed.fitPage('FitPageWidth');
      } else if (ed.zoomFactor !== 1) {
        ed.zoomFactor = 1;
      }
    } catch {
      // Syncfusion not ready (no document open / not created yet) - ignore.
    }
  }

  /**
   * Tell Syncfusion the WRITING FRAME changed width, when nothing else will.
   *
   * Syncfusion's DocumentEditor measures its container once and re-measures only on its own
   * `window.resize` listener or on `resize()`. A ReviewPanel width change is a CSS grid-track change
   * (`--review-panel-width`) that fires no window resize, so without this the canvas keeps its old width
   * and the document is drawn clipped under the panel.
   *
   * Deferred, because the width is a template binding not yet applied when the pointerup or keydown
   * handler returns. Coalesced (the pending guard), because `resize()` relays out the whole document and
   * a held arrow key lands here dozens of times a second. Hung off `ngZone.onStable`, NOT `setTimeout`:
   * `eventCoalescing: true` (app.config.ts) moves the tick after a DOM event into a
   * `requestAnimationFrame`, and a `setTimeout(0)` runs before it, so it would measure the width from one
   * change ago. `onStable` emits after the tick, outside the zone, so the relayout does not tick again.
   *
   * Does NOT touch `zoomFactor` (unlike {@link applyFocusFit}): a panel resize must keep the author's zoom.
   */
  private notifyEditorFrameResize(): void {
    if (this.editorFrameResizePending) return;
    this.editorFrameResizePending = true;
    this.ngZone.onStable.pipe(take(1), takeUntil(this.destroy$)).subscribe(() => {
      this.editorFrameResizePending = false;
      const ed = this.docEditor?.documentEditor;
      if (!ed) return;
      try {
        ed.resize();
      } catch {
        // Syncfusion not ready (no document open / not created yet) - ignore.
      }
    });
  }

  /**
   * Clamp a candidate panel width to the allowed range. The max end is the VIEWPORT-DERIVED ceiling
   * (see {@link REVIEW_PANEL_MAX_WIDTH}), so the same call clamps a drag on a 4K screen and a restore
   * on a laptop correctly.
   *
   * The ceiling is bounded below by MIN before it is used, so the result never exceeds its own ceiling
   * whatever the two constants are set to.
   */
  private clampReviewPanelWidth(px: number): number {
    const ceiling = Math.max(
      EditorPageComponent.REVIEW_PANEL_MIN_WIDTH,
      EditorPageComponent.effectiveReviewPanelMaxWidth()
    );
    return Math.max(
      EditorPageComponent.REVIEW_PANEL_MIN_WIDTH,
      Math.min(ceiling, Math.round(px))
    );
  }

  /**
   * Re-clamp the panel when the window changes size, because the ceiling moves with the viewport: a
   * panel dragged to 1200px on a wide monitor would otherwise keep 1200px after the window is shrunk
   * to 1000px and swallow the whole editor.
   *
   * Does NOT persist: the stored width is the author's CHOICE, and a small window must not overwrite it.
   * The stored value is re-clamped on the next load.
   *
   * Hand-registered OUTSIDE the Angular zone, not `@HostListener('window:resize')`: a host listener ticks
   * change detection on every resize event, and {@link ngDoCheck} and {@link ngAfterViewChecked} run on
   * every pass. The listener is rAF-coalesced (one clamp per frame) and re-enters the zone only when the
   * width actually changes, since a write outside the zone leaves the binding unpainted. Syncfusion is
   * notified too, as on the drag path: the grid-track change fires no layout event it would see.
   */
  private readonly onWindowResizeEvent = (): void => {
    if (this.windowResizeFrame !== null) return;
    this.windowResizeFrame = requestAnimationFrame(() => {
      this.windowResizeFrame = null;
      this.reclampReviewPanelWidthForViewport();
    });
  };

  /**
   * The coalesced body of {@link onWindowResizeEvent}. Split out so a spec can drive the clamp without
   * having to fake an animation frame, and so the "only re-enter the zone on a real change" rule has
   * one statement rather than being spread across the listener.
   */
  private reclampReviewPanelWidthForViewport(): void {
    const clamped = this.clampReviewPanelWidth(this.reviewPanelWidth);
    if (clamped === this.reviewPanelWidth) return;
    this.ngZone.run(() => {
      this.reviewPanelWidth = clamped;
      this.notifyEditorFrameResize();
    });
  }

  /** Restore the persisted panel width from localStorage (clamped); falls back to the default. */
  private restoreReviewPanelWidth(): void {
    try {
      const raw = localStorage.getItem(EditorPageComponent.REVIEW_PANEL_WIDTH_KEY);
      const parsed = raw != null ? Number(raw) : NaN;
      if (Number.isFinite(parsed)) {
        this.reviewPanelWidth = this.clampReviewPanelWidth(parsed);
      }
    } catch {
      // localStorage unavailable (private mode / SSR): keep the default width.
    }
  }

  /** Persist the current panel width to localStorage. */
  private persistReviewPanelWidth(): void {
    try {
      localStorage.setItem(
        EditorPageComponent.REVIEW_PANEL_WIDTH_KEY,
        String(this.reviewPanelWidth)
      );
    } catch {
      // Ignore persistence failures; the in-memory width still applies for this session.
    }
  }

  /**
   * Begin a drag-to-resize on the ReviewPanel gutter. The handle sits on the panel's PHYSICAL LEFT
   * edge (the editor-facing boundary of the rightmost grid column), independent of the panel's
   * content direction. Dragging the pointer LEFT widens the panel; dragging RIGHT narrows it.
   */
  onReviewResizeStart(event: PointerEvent): void {
    const handle = event.currentTarget as HTMLElement | null;
    if (!handle) return;
    event.preventDefault();
    this.resizeDrag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: this.reviewPanelWidth,
      handle,
    };
    this.isResizingReviewPanel = true;
    try {
      handle.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is best-effort; pointermove/up still fire without it.
    }
  }

  /** Update the panel width as the pointer moves (no persistence yet). */
  onReviewResizeMove(event: PointerEvent): void {
    const drag = this.resizeDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    // The handle is on the panel's PHYSICAL LEFT edge, so the delta is purely physical and
    // independent of content direction: moving the pointer LEFT (clientX decreasing) widens the
    // panel, moving RIGHT narrows it. widen = startX - currentX.
    const widen = drag.startX - event.clientX;
    this.reviewPanelWidth = this.clampReviewPanelWidth(drag.startWidth + widen);
  }

  /**
   * End the drag, persist the chosen width, and tell Syncfusion the writing frame moved.
   *
   * The notify belongs here, not in {@link onReviewResizeMove}: `resize()` relays out the whole document,
   * so one per pointermove would stall the editor; the grid track follows the pointer, and only the final
   * width has to be measured.
   */
  onReviewResizeEnd(event: PointerEvent): void {
    const drag = this.resizeDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    try {
      drag.handle.releasePointerCapture(event.pointerId);
    } catch {
      // ignore
    }
    this.resizeDrag = null;
    this.isResizingReviewPanel = false;
    this.persistReviewPanelWidth();
    this.notifyEditorFrameResize();
  }

  /**
   * Keyboard resize for the separator handle: arrow keys nudge the width by a step, Home jumps to
   * the max and End to the min. The handle is on the panel's PHYSICAL LEFT edge, so ArrowLeft widens (increase
   * width) and ArrowRight narrows - matching the drag direction, independent of content direction.
   *
   * Every branch that changes the width notifies Syncfusion, the Home/End jumps above all, since they make
   * the largest change the UI can. A held arrow key is coalesced by {@link notifyEditorFrameResize} itself.
   */
  onReviewResizeKeydown(event: KeyboardEvent): void {
    const step = 16;
    let next: number | null = null;
    switch (event.key) {
      case 'ArrowLeft':
        next = this.reviewPanelWidth + step;
        break;
      case 'ArrowRight':
        next = this.reviewPanelWidth - step;
        break;
      case 'Home':
        // The viewport-derived ceiling, not the 640 floor, so the keyboard reaches the same width a
        // drag can.
        next = EditorPageComponent.effectiveReviewPanelMaxWidth();
        break;
      case 'End':
        next = EditorPageComponent.REVIEW_PANEL_MIN_WIDTH;
        break;
      default:
        return;
    }
    event.preventDefault();
    this.reviewPanelWidth = this.clampReviewPanelWidth(next);
    this.persistReviewPanelWidth();
    this.notifyEditorFrameResize();
  }

  private pendingLoadTarget: { chapterId: string; sceneId?: string } | null = null;
  private isOpeningDocument = false;
  /** Last suggestion ranges applied for highlights; used for re-application when needed. */
  private lastSuggestionRanges: { suggestionId?: string; startOffset: number; endOffset: number }[] = [];
  /** Scroll target set by accept/dismiss; consumed by scheduleScrollToTarget after the last editor.open() settles. */
  private _pendingScrollTarget: { startOffset: number; endOffset: number; originalText?: string } | null = null;
  private _scrollSettleTimer: ReturnType<typeof setTimeout> | null = null;
  private customToolbar: EjToolbar | null = null;
  private fontFamilyCombo: ComboBox | null = null;
  private fontSizeCombo: ComboBox | null = null;
  private fontColorPicker: ColorPicker | null = null;
  private highlightColorSplitBtn: SplitButton | null = null;
  private _highlightColorElement: HTMLElement | null = null;
  private _highlightColorInputElement: HTMLElement | null = null;
  private _appliedHighlightColor = 'rgb(255, 255, 0)';
  private _onHighlightColorClickHandler: ((e: Event) => void) | null = null;
  private _imagePicker: HTMLInputElement | null = null;
  private _onImagePickerChangeHandler: ((e: Event) => void) | null = null;
  private _imageDropdown: DropDownButton | null = null;
  private _bulletListDropdown: DropDownButton | null = null;
  private _numberedListDropdown: DropDownButton | null = null;
  private readonly _onEditorSelectionChange = () => {
    setTimeout(() => this.onToolbarSelectionChange(), 20);
  };
  private readonly _onEditorDocumentChange = () => {
    this.enableDisableUndoRedo();
  };

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private bookService: BookService,
    private chapterService: ChapterService,
    private sceneService: SceneService,
    private syncService: SyncService,
    private documentVersionService: DocumentVersionService,
    private analysisService: AnalysisService,
    private jobRegistry: JobRegistryService,
    private sfdtService: SfdtManipulationService,
    private editorTextService: EditorTextService,
    private suggestionAnchorService: SuggestionAnchorService,
    private reviseContext: ReviseContextService,
    /** Where a citation chip's `focus` query param is handed off to the dashboard. */
    private surfaceFocus: BookSurfaceFocusService,
    /**
     * Where the chapter on screen is published for the assistant drawer (app chrome, mounted once for
     * the life of the app). See {@link publishAmbientChapter}.
     */
    private ambientChapter: AmbientChapterService,
    /** The window-resize listener is registered outside this zone. See {@link onWindowResizeEvent}. */
    private ngZone: NgZone
  ) {
    // Registered here so it is live from component creation, and outside the zone: see onWindowResizeEvent.
    this.ngZone.runOutsideAngular(() => {
      window.addEventListener('resize', this.onWindowResizeEvent);
    });
  }

  ngOnInit(): void {
    this.restoreReviewPanelWidth();

    // Two decoupled signals drive the imported-book experience: the `imported=1` query param ALONE opens
    // the ReviewPanel in Review mode; the router nav state, present only on the navigation FROM the import
    // page, also shows the one-time handoff card. Books without the param keep the Edit-help default.
    const nav = this.router.getCurrentNavigation();
    const routerState = (nav?.extras?.state as Record<string, unknown> | undefined) ?? null;
    // queryParams snapshot is available synchronously from the snapshot before subscribing.
    const importedParam = this.route.snapshot.queryParams['imported'];
    if (importedParam) {
      // The query param alone is sufficient to default imported books to Review mode (survives refresh).
      this.reviewMode = 'review';
      this.reviewPanelOpen = true;
    }
    if (importedParam && routerState) {
      // ADDITIONALLY: this is a fresh navigation from the import page (nav state present). Show the
      // ephemeral handoff card with the chapter/word/part counts from the router state. The card
      // does NOT appear on refresh (no nav state after refresh), so it is truly ephemeral.
      this.showHandoffCard = true;
      this.importedChapters = (typeof routerState['importedChapters'] === 'number')
        ? routerState['importedChapters'] as number : null;
      this.importedWords = (typeof routerState['importedWords'] === 'number')
        ? routerState['importedWords'] as number : null;
      this.importedParts = (typeof routerState['importedParts'] === 'number')
        ? routerState['importedParts'] as number : null;
    }
    if (importedParam) {
      // Strip the consumed `imported=1` param: left in the URL it re-forces Review mode on every refresh
      // and overrides a later "Just let me edit" choice ({@link onHandoffEditMode}). A replaceUrl merge
      // keeps every other query param and adds no history entry.
      this.router.navigate([], {
        relativeTo: this.route,
        queryParams: { imported: null },
        queryParamsHandling: 'merge',
        replaceUrl: true,
      });
    }

    // The assistant's citation chips deep-link here via `focus`. SUBSCRIBED, not read from the snapshot:
    // a chip pressed while already on this book's page changes only the query params, so ngOnInit does
    // not run again and a snapshot read would work only on a cold load.
    this.route.queryParams.pipe(takeUntil(this.destroy$)).subscribe(params => {
      const request = parseBookSurfaceFocus(params['focus'], params['chapter']);
      if (request) this.consumeSurfaceFocus(request);
    });

    // ONE registry subscription for the page lifetime, not per book: the derivation filters on the CURRENT
    // bookId each time it runs, so the wrong-book guard is structural, not a race with a late emit.
    this.jobRegistry.activeJobs$.pipe(takeUntil(this.destroy$)).subscribe(jobs => {
      this.activeJobsSnapshot = jobs;
      this.rebuildSpineSignals();
    });

    this.route.params.pipe(takeUntil(this.destroy$)).subscribe(params => {
      const previousBookId = this.bookId;
      this.bookId = params['bookId'] ?? null;
      // FIRST, before anything below loads the new book, so a focus held for the previous book cannot be
      // applied by a load it no longer belongs to. Keyed on the id CHANGE, so a same-book re-emit never
      // discards a focus still waiting for its own book's payload.
      if (this.bookId !== previousBookId) {
        this.reconcilePendingFocusWithBook(this.bookId);
      }
      // The revise context ("Addressing: <one-liner>" chip) is a root singleton consumed inside this book's
      // editor view, so a book switch resets it, or a previous book's finding could re-show its chip in the
      // new book. Keyed on the bookId VALUE change so a same-book re-emit never clears an active context.
      if (this.bookId !== previousBookId) {
        this.reviseContext.clear();
        // The handoff card and its counts are read ONCE in ngOnInit for the first book; an in-place book
        // switch has no fresh nav state, so they must not carry over. Reset only when previousBookId is
        // non-null, so the card ngOnInit showed for the first load is kept.
        if (previousBookId !== null) {
          this.showHandoffCard = false;
          this.importedChapters = null;
          this.importedWords = null;
          this.importedParts = null;
        }
      }
      // A book switch invalidates the previous book's spine (chapters and running state are per-book), so a
      // job for the OLD book cannot light the new one before its payload lands. Guarded on a real id change
      // so a same-book re-emit never blanks the loaded book under the chapter tree.
      if (this.bookId !== previousBookId) {
        this.book = null;
        this.rebuildSpineSignals();
      }
      if (this.bookId) {
        this.syncService.connect().then(() => this.syncService.joinBook(this.bookId!));
        this.bookService.getById(this.bookId).subscribe(b => {
          this.book = b;
          this.rebuildSpineSignals();
          this.rebuildReviewModeOptions();
          // Re-track any build already in flight for this book (another tab, or running across a refresh).
          // This is what lights the affordance while the dashboard is unmounted: reattach re-populates the
          // registry and the subscription above reads it. One reattach per book load; no second poller.
          if (this.bookId === b.id) {
            // reattach normalizes the language to a base code; the fallback keys an empty book language
            // to the app-default 'he' slot.
            this.jobRegistry.reattach(b.id, b.language?.trim() || 'he');
          }
          // A chapter-text chip that landed before the chapter list did (a cold load straight into the
          // link). Applied HERE, and BEFORE the default first-chapter selection below, so the deep link
          // wins over the default rather than being overwritten by it.
          if (this.pendingChapterFocusOrder !== null) {
            const pending = this.pendingChapterFocusOrder;
            this.pendingChapterFocusOrder = null;
            this.focusChapterByOrder(pending);
          }
          if (b.chapters.length && !this.selectedChapterId) this.selectChapter(b.chapters[0]);
        });
      }
    });
    this.contentChanged$
      .pipe(debounceTime(400), takeUntil(this.destroy$))
      .subscribe(() => this.refreshDocumentPlainText());
    this.syncService.chapterUpdated$.pipe(takeUntil(this.destroy$)).subscribe(ev => {
      if (this.book && ev.bookId === this.bookId) {
        const ch = this.book.chapters.find(c => c.id === ev.chapterId);
        if (ch) { ch.wordCount = ev.wordCount; ch.updatedAt = ev.updatedAt; }
      }
    });
    // `BookDetailDto.exportableChapterCount` is the exporter's own answer and must not be derived here,
    // so it is refreshed by refetching the book on the server's hub echoes rather than on
    // {@link saveCurrentDocument}: `ChapterUpdated` goes to the `book:{bookId}` group this page joined, so
    // it covers the author's own save, another tab and a collaborator. Scene events are included because
    // the exporter reads the scenes once one is written (`ChapterTextSource.ScenesHoldTheChaptersCurrentText`,
    // `UpdatedAt > CreatedAt`), and a scene write, delete, clear or reorder can move that.
    // Not listed: `chapterReordered$` (changes no chapter's content or presence) and `chapterDeleted$`
    // (not subscribed on this page, so a remote delete leaves a phantom chapter; the local delete
    // refreshes itself, see {@link deleteChapter}). With the hub down the count is stale, like the tree.
    merge(
      this.syncService.chapterUpdated$,
      this.syncService.chapterCreated$,
      this.syncService.sceneCreated$,
      this.syncService.sceneUpdated$,
      this.syncService.sceneDeleted$,
      this.syncService.scenesCleared$,
      this.syncService.scenesReordered$,
    )
      .pipe(takeUntil(this.destroy$))
      .subscribe(ev => {
        if (this.book && ev.bookId === this.bookId) this.refreshBook();
      });
    this.syncService.chapterReordered$.pipe(takeUntil(this.destroy$)).subscribe(ev => {
      if (!this.book || ev.bookId !== this.bookId) return;
      const orderMap = new Map(ev.newOrder.map(o => [o.chapterId, o.order]));
      this.book.chapters.forEach(ch => {
        const newOrder = orderMap.get(ch.id);
        if (newOrder != null) ch.order = newOrder;
      });
      this.book.chapters.sort((a, b) => a.order - b.order);
      // An IN-PLACE mutation, so the ambient publish's reference key cannot see it. The open chapter's
      // ORDER is what the server's chapter refs are keyed on, so a reorder must bump the revision.
      this.chapterListRevision++;
    });
    this.syncService.sceneCreated$.pipe(takeUntil(this.destroy$)).subscribe(ev => {
      if (ev.bookId !== this.bookId) return;
      this.loadScenesForChapter(ev.chapterId);
    });
    this.syncService.sceneUpdated$.pipe(takeUntil(this.destroy$)).subscribe(ev => {
      if (ev.bookId !== this.bookId) return;
      this.loadScenesForChapter(ev.chapterId);
    });
    this.syncService.sceneDeleted$.pipe(takeUntil(this.destroy$)).subscribe(ev => {
      if (ev.bookId !== this.bookId) return;
      this.scenesByChapter = { ...this.scenesByChapter, [ev.chapterId]: (this.scenesByChapter[ev.chapterId] ?? []).filter(s => s.id !== ev.sceneId) };
      if (this.selectedSceneId === ev.sceneId) {
        this.selectedSceneId = null;
        if (this.selectedChapterId) this.loadChapterContent(this.selectedChapterId);
      }
    });
    this.syncService.scenesCleared$.pipe(takeUntil(this.destroy$)).subscribe(ev => {
      if (ev.bookId !== this.bookId) return;
      this.scenesByChapter = { ...this.scenesByChapter, [ev.chapterId]: [] };
      if (this.selectedChapterId === ev.chapterId && this.selectedSceneId) {
        this.selectedSceneId = null;
        this.loadChapterContent(ev.chapterId);
      }
    });
    this.syncService.scenesReordered$.pipe(takeUntil(this.destroy$)).subscribe(ev => {
      if (ev.bookId !== this.bookId) return;
      this.loadScenesForChapter(ev.chapterId);
    });

    window.addEventListener('beforeunload', this.handleBeforeUnload);
  }

  private loadScenesForChapter(chapterId: string): void {
    if (!this.bookId) return;
    this.sceneService.getAll(this.bookId, chapterId).subscribe(list => {
      this.scenesByChapter = { ...this.scenesByChapter, [chapterId]: list };
    });
  }

  /**
   * Re-ask the SERVER for this book and rebuild everything derived from it ({@link book}, the review-mode
   * options and {@link spineSignals}); the rebuild lives here so a new caller cannot forget it.
   * {@link addChapter} and the route-param load fetch the book themselves and bypass this.
   *
   * Coalesced, because callers arrive in bursts (one `ChapterCreated` per imported chapter, one
   * `SceneCreated` per split scene): a refresh asked for while one is in flight runs once after it, so
   * the last state read is the latest and a burst costs one follow-up per in-flight request, not one per
   * event. The response is applied only if the route is still on the book it was asked for, so a late
   * payload cannot overwrite the next book.
   */
  private refreshBook(): void {
    if (!this.bookId) return;
    if (this.bookRefreshInFlight) { this.bookRefreshQueued = true; return; }
    this.bookRefreshInFlight = true;
    const requestedFor = this.bookId;
    this.bookService.getById(requestedFor).subscribe({
      next: b => {
        this.bookRefreshInFlight = false;
        if (requestedFor !== this.bookId) { this.bookRefreshQueued = false; return; }
        this.book = b;
        this.rebuildReviewModeOptions();
        this.rebuildSpineSignals();
        if (this.bookRefreshQueued) {
          this.bookRefreshQueued = false;
          this.refreshBook();
        }
      },
      error: () => {
        // A failed refresh leaves the last known payload on screen rather than blanking the page; the
        // queued follow-up is dropped with it, since the next event will ask again.
        this.bookRefreshInFlight = false;
        this.bookRefreshQueued = false;
      },
    });
  }

  onReorder(newOrder: { chapterId: string; order: number }[]): void {
    if (!this.bookId || !this.book) return;
    this.chapterService.reorder(this.bookId, newOrder).subscribe({
      next: (updated) => {
        // Replace local chapter list with server-confirmed order & metadata
        this.book!.chapters = [...updated].sort((a, b) => a.order - b.order);
      },
      error: () => {
        console.error('Failed to reorder chapters');
        // Reload from server to avoid inconsistent state
        this.refreshBook();
      }
    });
  }

  addChapter(): void {
    if (!this.bookId || !this.book) return;
    const he = this.reviewPanelIsHebrew;
    const defaultTitle = he ? 'פרק חדש' : 'New chapter';
    const title = prompt(he ? 'כותרת הפרק' : 'Chapter title', defaultTitle)?.trim() || defaultTitle;
    this.chapterService.create(this.bookId, title, null, this.book.chapters.length).subscribe({
      next: (created) => {
        this.bookService.getById(this.bookId!).subscribe(b => {
          this.book = b;
          this.rebuildReviewModeOptions();
          this.selectChapter(created);
        });
      },
      error: () => alert(he ? 'הוספת הפרק נכשלה.' : 'Failed to add chapter.')
    });
  }

  renameChapter(ch: ChapterSummaryDto): void {
    if (!this.bookId || !this.book) return;
    const current = ch.title;
    const he = this.reviewPanelIsHebrew;
    const next = prompt(he ? 'שינוי שם הפרק:' : 'Rename chapter:', current)?.trim();
    if (!next || next === current) {
      return;
    }

    this.chapterService.update(this.bookId, ch.id, { title: next }).subscribe({
      next: (updated) => {
        const target = this.book!.chapters.find(c => c.id === updated.id);
        if (target) {
          target.title = updated.title;
          // In place, so the ambient publish's reference key cannot see it; the drawer names the
          // chapter by its title, so a rename must bump the revision.
          this.chapterListRevision++;
        }
      },
      error: () => {
        alert(he ? 'שינוי שם הפרק נכשל.' : 'Failed to rename chapter.');
      }
    });
  }

  deleteChapter(ch: ChapterSummaryDto): void {
    if (!this.bookId || !this.book) return;
    const confirmed = confirm(this.reviewPanelIsHebrew
      ? `למחוק את הפרק "${ch.title}"? לא ניתן לבטל פעולה זו.`
      : `Delete chapter "${ch.title}"? This cannot be undone.`);
    if (!confirmed) return;

    this.chapterService.delete(this.bookId, ch.id).subscribe({
      next: () => {
        this.book!.chapters = this.book!.chapters.filter(c => c.id !== ch.id);
        if (this.selectedChapterId === ch.id) {
          const first = this.book!.chapters[0];
          this.selectedChapterId = null;
          this.selectedSceneId = null;
          this.expandedChapterIds = this.expandedChapterIds.filter(id => id !== ch.id);
          const next = { ...this.scenesByChapter };
          delete next[ch.id];
          this.scenesByChapter = next;
          if (first) this.selectChapter(first);
        }
        // A delete can change the EXPORTER's count, which the local `filter` cannot compute. This page
        // does not observe `chapterDeleted$` (see the merged refresh in ngOnInit), so it asks here.
        this.refreshBook();
      },
      error: () => {
        alert(this.reviewPanelIsHebrew ? 'מחיקת הפרק נכשלה.' : 'Failed to delete chapter.');
      }
    });
  }

  ngOnDestroy(): void {
    window.removeEventListener('beforeunload', this.handleBeforeUnload);
    // The resize listener is hand-registered (constructor), so it is hand-removed, and the queued rAF is
    // cancelled or it would clamp a width on a destroyed view. The deferred resize() is a
    // `takeUntil(destroy$)` subscription, and destroy$ fires below.
    window.removeEventListener('resize', this.onWindowResizeEvent);
    if (this.windowResizeFrame !== null) {
      cancelAnimationFrame(this.windowResizeFrame);
      this.windowResizeFrame = null;
    }
    // This page is the only publisher of the open chapter, so leaving it means nothing is open: the
    // import and export pages report no ambient chapter though `BookContextService` still names the book.
    this.ambientChapter.clear();
    // Both focus one-shots die with the page. The write is redundant on a dying instance; it keeps the
    // reset stated at every trigger, so "where is this cleared" finds all of them.
    this.pendingSurfaceFocus = null;
    this.pendingChapterFocusOrder = null;
    this.pendingFocusBookId = null;
    // The two navigation one-shots die here too; their field docs name teardown as a drop trigger.
    this.clearPendingNavigationIntents();
    if (this.bookId) this.syncService.leaveBook(this.bookId);
    if (this._scrollSettleTimer) clearTimeout(this._scrollSettleTimer);
    this.destroyCustomToolbar();
    this.destroy$.next();
    this.destroy$.complete();
  }

  private handleBeforeUnload = (event: BeforeUnloadEvent): void => {
    if (this.hasPendingChanges) {
      event.preventDefault();
      event.returnValue = '';
    }
  };

  /** Valid empty SFDT with one paragraph so selection/layout have a valid target (avoids Syncfusion length/currentWidget errors). RTL-friendly for Hebrew. */
  private static readonly EMPTY_SFDT = '{"sections":[{"blocks":[{"paragraphFormat":{"bidi":true},"inlines":[{"characterFormat":{"bidi":true},"text":""}]}],"headersFooters":{}}]}';

  selectChapter(ch: ChapterSummaryDto): void {
    const load = () => {
      this.resetScrollTarget();
      this.selectedChapterId = ch.id;
      this.selectedSceneId = null;
      if (!this.bookId) return;
      if (!this.docEditor) {
        this.pendingLoadTarget = { chapterId: ch.id };
        return;
      }
      this.pendingLoadTarget = null;
      this.loadChapterContent(ch.id);
    };
    if (this.hasPendingChanges) this.saveCurrentDocument(load);
    else load();
  }

  selectScene(event: { scene: SceneSummaryDto; chapterId: string }): void {
    const load = () => {
      this.resetScrollTarget();
      this.selectedChapterId = event.chapterId;
      this.selectedSceneId = event.scene.id;
      if (!this.bookId) return;
      if (!this.docEditor) {
        this.pendingLoadTarget = { chapterId: event.chapterId, sceneId: event.scene.id };
        return;
      }
      this.pendingLoadTarget = null;
      this.loadSceneContent(event.chapterId, event.scene.id);
    };
    if (this.hasPendingChanges) this.saveCurrentDocument(load);
    else load();
  }

  onToggleExpandChapter(chapterId: string): void {
    const idx = this.expandedChapterIds.indexOf(chapterId);
    if (idx >= 0) {
      this.expandedChapterIds = this.expandedChapterIds.filter(id => id !== chapterId);
    } else {
      this.expandedChapterIds = [...this.expandedChapterIds, chapterId];
      this.loadScenesForChapter(chapterId);
    }
  }

  /**
   * Splits a chapter into scenes. A chapter with footnotes or endnotes is refused first (409
   * `chapterHasNotes`), because scenes are rebuilt from plain text and would not carry the notes; the author
   * is asked, and only a yes repeats the split with the loss accepted.
   */
  onSplitScenes(ch: ChapterSummaryDto): void {
    if (this.bookId) this.requestSplit(this.bookId, ch, false);
  }

  /**
   * The editor is reused in place across books, so each answer is checked when it lands: after teardown or a
   * switch away from `bookId` it is dropped. Once the author has been asked, a yes retries with the captured
   * `bookId`, never the live one, even if the page switched book while the dialog was open.
   */
  private requestSplit(bookId: string, ch: ChapterSummaryDto, acceptNotesLoss: boolean): void {
    this.sceneService.splitScenes(bookId, ch.id, acceptNotesLoss).pipe(takeUntil(this.destroy$)).subscribe({
      next: (list) => {
        if (this.bookId !== bookId) return;
        this.scenesByChapter = { ...this.scenesByChapter, [ch.id]: list };
        if (!this.expandedChapterIds.includes(ch.id)) {
          this.expandedChapterIds = [...this.expandedChapterIds, ch.id];
        }
      },
      error: (err: unknown) => {
        if (this.bookId !== bookId) return;
        const blocked = this.splitBlockedByNotes(err);
        if (blocked && !acceptNotesLoss) {
          if (confirm(this.splitNotesLossMessage(ch, blocked.noteCount))) this.requestSplit(bookId, ch, true);
          return;
        }
        alert(this.splitFailureMessage(err));
      }
    });
  }

  /**
   * The split route answers 409 only for a chapter that has text, so a 409 that reaches an alert (a body
   * that does not parse, or the accepted split refused again) must not tell the author to save first.
   */
  private splitFailureMessage(err: unknown): string {
    const he = this.reviewPanelIsHebrew;
    if ((err as { status?: number } | null)?.status === 409) {
      return he ? 'לא ניתן היה לפצל את הפרק כרגע. נסו שוב.' : 'The chapter could not be split right now. Try again.';
    }
    return he
      ? 'הפיצול לסצנות נכשל. שמרו תחילה את הפרק כדי שיהיה לו תוכן לפיצול.'
      : 'Split scenes failed. Save the chapter first so it has content to split.';
  }

  private splitBlockedByNotes(err: unknown): SplitScenesBlockedDto | null {
    const body = (err as { status?: number; error?: Partial<SplitScenesBlockedDto> } | null);
    return body?.status === 409
      && body.error?.code === SPLIT_BLOCKED_CHAPTER_HAS_NOTES
      && typeof body.error.noteCount === 'number'
      ? { code: SPLIT_BLOCKED_CHAPTER_HAS_NOTES, noteCount: body.error.noteCount }
      : null;
  }

  private splitNotesLossMessage(ch: ChapterSummaryDto, noteCount: number): string {
    return this.reviewPanelIsHebrew
      ? `בפרק "${ch.title}" יש הערות שוליים או הערות סיום (${noteCount}). הסצנות נבנות מהטקסט של הפרק, ולכן ההערות לא יופיעו בהן. אחרי שתערכו סצנה, גם הייצוא של הפרק לא יכלול אותן. לפצל בכל זאת?`
      : `Chapter "${ch.title}" has footnotes or endnotes (${noteCount}). Scenes are built from the chapter's text, so the notes will not be in them. Once you edit a scene, the chapter's export will not include them either. Split anyway?`;
  }

  onDeleteScene(event: { scene: SceneSummaryDto; chapterId: string }): void {
    if (!this.bookId) return;
    const { scene, chapterId } = event;
    const confirmed = confirm(this.reviewPanelIsHebrew
      ? `למחוק את הסצנה "${scene.title}"? לא ניתן לבטל פעולה זו.`
      : `Delete scene "${scene.title}"? This cannot be undone.`);
    if (!confirmed) return;
    // Optimistically remove the scene from the tree (cheap and reversible). Do NOT
    // switch the editor away from the scene yet: loading chapter content here would
    // open over the scene document and reset hasPendingChanges before the delete is
    // confirmed, so a failed delete would discard unsaved scene edits even though the
    // scene still exists. Switch the editor only once the server confirms the delete.
    this.scenesByChapter = {
      ...this.scenesByChapter,
      [chapterId]: (this.scenesByChapter[chapterId] ?? []).filter(s => s.id !== scene.id)
    };
    this.sceneService.delete(this.bookId, chapterId, scene.id).subscribe({
      next: () => {
        // Deletion confirmed: if this scene is still the open one, leave it and show
        // the chapter instead. (If the user navigated elsewhere meanwhile, do nothing.)
        if (this.selectedSceneId === scene.id) {
          this.selectedSceneId = null;
          this.loadChapterContent(chapterId);
        }
      },
      error: () => {
        // The scene was not deleted. Reconcile the tree from the server; the editor
        // was never touched, so the still-selected scene and its unsaved edits remain.
        alert(this.reviewPanelIsHebrew ? 'מחיקת הסצנה נכשלה.' : 'Failed to delete scene.');
        this.loadScenesForChapter(chapterId);
      }
    });
    // sceneDeleted$ from SignalR also removes the scene and switches the editor on the
    // originating client once the server broadcasts; with the list already filtered and
    // (on success) the selection cleared, it is a no-op.
  }

  onClearScenes(ch: ChapterSummaryDto): void {
    const bookId = this.bookId;
    if (!bookId) return;
    const confirmed = confirm(this.reviewPanelIsHebrew
      ? `להסיר את כל הסצנות מ"${ch.title}"? תוכן הפרק נשמר; רק חלוקת הסצנות מוסרת.`
      : `Remove all scenes from "${ch.title}"? The chapter content is kept; only the scene split is removed.`);
    if (!confirmed) return;
    this.sceneService.clear(bookId, ch.id).subscribe({
      next: () => {
        this.scenesByChapter = { ...this.scenesByChapter, [ch.id]: [] };
        if (this.selectedChapterId === ch.id && this.selectedSceneId) {
          this.selectedSceneId = null;
          this.loadChapterContent(ch.id);
        }
      },
      error: () => {
        alert(this.reviewPanelIsHebrew ? 'הסרת הסצנות נכשלה. נסו שוב.' : 'Failed to remove scenes. Please try again.');
        // The clear may have applied server-side despite the HTTP error (or a hub
        // event already mutated local state). Reload the scene list AND reconcile
        // the selection against the server: if the selected scene in this chapter is
        // gone from the server, drop it and switch to chapter content so the user is
        // not left editing or saving against a scene that no longer exists. If the
        // clear truly failed, the scene survives the reload and selection is kept.
        this.sceneService.getAll(bookId, ch.id).subscribe({
          next: list => {
            this.scenesByChapter = { ...this.scenesByChapter, [ch.id]: list };
            if (
              this.selectedChapterId === ch.id &&
              this.selectedSceneId &&
              !list.some(s => s.id === this.selectedSceneId)
            ) {
              this.selectedSceneId = null;
              this.loadChapterContent(ch.id);
            }
          },
          error: () => {
            // The reconcile reload also failed, so we cannot confirm whether the
            // selected scene survived. The clear may well have applied (server or
            // SignalR), so to avoid leaving the user editing/saving against a scene
            // that may no longer exist, drop the selection and show chapter content -
            // but only when there are no unsaved edits, which must not be silently
            // discarded on an unverified state (mirrors the delete/save guards).
            if (this.selectedChapterId === ch.id && this.selectedSceneId && !this.hasPendingChanges) {
              this.selectedSceneId = null;
              this.loadChapterContent(ch.id);
            }
          }
        });
      }
    });
    // scenesCleared$ from SignalR handles multi-client sync; setting the list to []
    // again when the event arrives is idempotent.
  }

  private loadChapterContent(chapterId: string): void {
    // Every exit below settles the held phrase except a throw from `open()` inside the try, which skips
    // the settle and leaves the phrase armed for a later open of this chapter.
    if (!this.bookId || !this.docEditor) {
      this.settlePendingExcerptNavigation(chapterId, false);
      return;
    }
    this.chapterService.getById(this.bookId, chapterId).subscribe({
      next: dto => {
        const raw = dto.contentSfdt?.trim();
        let sfdt = raw && raw !== '{"sections":[{"blocks":[]}]}' ? raw : EditorPageComponent.EMPTY_SFDT;
        sfdt = this.sfdtService.ensureSfdtRtl(sfdt, this.editorDirection === 'rtl');
        this.isOpeningDocument = true;
        setTimeout(() => {
          try {
            if (!this.docEditor?.documentEditor || this.selectedChapterId !== chapterId || this.selectedSceneId) {
              // Nothing opened, but this attempt was the phrase's chance: left armed, it jumps the editor
              // the next time the reader opens this chapter.
              this.settlePendingExcerptNavigation(chapterId, false);
              return;
            }
            this.docEditor.documentEditor.open(sfdt);
            this.hasPendingChanges = false;
            this.currentDocumentPlainText = this.editorTextService.refreshDocumentPlainText(this.docEditor, this.selectedChapterId) ?? '';
            this.documentOwnerChapterId = chapterId;
            this.documentOwnerSceneId = null;
            // open() resets the zoom to 100%; re-fit the page to the frame (focus mode only).
            this.applyFocusFit();
            // Settled here, not at the call site: the search is a literal match against the OPEN
            // document, and any earlier would search the outgoing one.
            this.settlePendingExcerptNavigation(chapterId, true);
          } finally {
            this.isOpeningDocument = false;
          }
        }, 0);
      },
      // A failed GET opens nothing, but must still settle: the phrase would otherwise outlive the only
      // load it was aimed at.
      error: () => this.settlePendingExcerptNavigation(chapterId, false),
    });
  }

  private loadSceneContent(chapterId: string, sceneId: string): void {
    if (!this.bookId || !this.docEditor) return;
    this.sceneService.getById(this.bookId, chapterId, sceneId).subscribe(dto => {
      const raw = dto.contentSfdt?.trim();
      let sfdt = raw && raw !== '{"sections":[{"blocks":[]}]}' ? raw : EditorPageComponent.EMPTY_SFDT;
      sfdt = this.sfdtService.ensureSfdtRtl(sfdt, this.editorDirection === 'rtl');
      this.isOpeningDocument = true;
      setTimeout(() => {
        try {
          if (!this.docEditor?.documentEditor || this.selectedSceneId !== sceneId) return;
          this.docEditor.documentEditor.open(sfdt);
          this.hasPendingChanges = false;
          this.currentDocumentPlainText = this.editorTextService.refreshDocumentPlainText(this.docEditor, this.selectedChapterId) ?? '';
          this.documentOwnerChapterId = chapterId;
          this.documentOwnerSceneId = sceneId;
          // open() resets the zoom to 100%; re-fit the page to the frame (focus mode only).
          this.applyFocusFit();
          // A scene is open, so a phrase aimed at the CHAPTER document is released without firing (a
          // search inside one scene misses or hits a coincidence). After the guard, not in a `finally`:
          // a stale scene load landing late must not disarm a chapter hint just armed.
          this.settlePendingExcerptNavigation(chapterId, false);
        } finally {
          this.isOpeningDocument = false;
        }
      }, 0);
    });
  }

  private applyRtlToSelectionDeferred(): void {
    if (this.editorDirection !== 'rtl') return;
    setTimeout(() => {
      if (!this.docEditor?.documentEditor) return;
      try {
        const sel = this.docEditor.documentEditor.selection;
        if (sel?.paragraphFormat) sel.paragraphFormat.bidi = true;
        if (sel?.characterFormat) sel.characterFormat.bidi = true;
      } catch {
        // Selection not ready; enableRtl on editor is enough
      }
    }, 100);
  }

  /** Set current selection (or paragraph) to RTL. */
  setSelectionRtl(): void {
    if (!this.docEditor?.documentEditor) return;
    try {
      const sel = this.docEditor.documentEditor.selection;
      if (sel?.paragraphFormat) sel.paragraphFormat.bidi = true;
      if (sel?.characterFormat) sel.characterFormat.bidi = true;
    } catch { /* ignore */ }
  }

  /** Set current selection (or paragraph) to LTR. */
  setSelectionLtr(): void {
    if (!this.docEditor?.documentEditor) return;
    try {
      const sel = this.docEditor.documentEditor.selection;
      if (sel?.paragraphFormat) sel.paragraphFormat.bidi = false;
      if (sel?.characterFormat) sel.characterFormat.bidi = false;
    } catch { /* ignore */ }
  }

  onContentChange(): void {
    if (!this.selectedChapterId) return;
    this.hasPendingChanges = true;
    this.contentChanged$.next();
    this.enableDisableUndoRedo();
  }

  /** Public save for the Save button. Only saves when there are pending changes. */
  saveCurrentDocument(onCompleted?: () => void): void {
    if (!this.bookId || !this.selectedChapterId || !this.docEditor || !this.hasPendingChanges || this.isOpeningDocument) {
      if (onCompleted) onCompleted();
      return;
    }
    // The editor keeps the previously-loaded document until a new load completes, so
    // during a transition the selected target can already point elsewhere while the
    // editor still holds the prior document. Most dangerously, deleting/clearing the
    // selected scene nulls selectedSceneId before loadChapterContent finishes, so a
    // save here would route to the chapter (else branch below) and write the scene's
    // SFDT into the chapter record. Only persist when the current target matches the
    // loaded document's owner; otherwise skip until the new document is opened.
    if (this.documentOwnerChapterId !== this.selectedChapterId || this.documentOwnerSceneId !== this.selectedSceneId) {
      if (onCompleted) onCompleted();
      return;
    }
    let sfdt: string;
    try {
      sfdt = this.docEditor.documentEditor.serialize();
      sfdt = this.sfdtService.stripHighlightFromSfdt(sfdt);
    } catch {
      if (onCompleted) onCompleted();
      return;
    }
    this.isSaving = true;
    if (this.selectedSceneId) {
      this.sceneService.update(this.bookId, this.selectedChapterId, this.selectedSceneId, { contentSfdt: sfdt }).subscribe({
        next: () => {
          this.isSaving = false;
          this.hasPendingChanges = false;
          if (onCompleted) onCompleted();
        },
        error: () => {
          this.isSaving = false;
          console.error('Failed to save scene');
          if (onCompleted) onCompleted();
        }
      });
    } else {
      this.chapterService.update(this.bookId, this.selectedChapterId, { contentSfdt: sfdt }).subscribe({
        next: () => {
          this.isSaving = false;
          this.hasPendingChanges = false;
          if (onCompleted) onCompleted();
        },
        error: () => {
          this.isSaving = false;
          console.error('Failed to save chapter');
          if (onCompleted) onCompleted();
        }
      });
    }
  }

  /** Returns a Promise that resolves when save completes (or immediately if nothing to save). Used by analysis panel and canDeactivate guard. */
  saveCurrentDocumentPromise(): Promise<void> {
    return new Promise(resolve => {
      if (!this.hasPendingChanges || !this.bookId || !this.selectedChapterId || !this.docEditor || this.isOpeningDocument) {
        resolve();
        return;
      }
      this.saveCurrentDocument(() => resolve());
    });
  }

  /** Callback for analysis panel: save before run so analysis uses latest content. */
  readonly saveBeforeRun = () => this.saveCurrentDocumentPromise();

  /**
   * The analysis panel started a run or a stream: open the run-progress dialog on a FRESH event stream.
   *
   * Both bindings change in the same change-detection pass, which the dialog collapses into a single
   * state-machine reset (see its ngOnChanges).
   */
  onAnalysisStarted(): void {
    this.runDialogAnalysisType = this.analysisPanel?.selectedAnalysisType ?? '';
    this.runEvents$ = new ReplaySubject<AnalysisRunEvent>(EditorPageComponent.RUN_EVENT_REPLAY);
    this.runDialogOpen = true;
    this.refreshDocumentPlainText();
  }

  /**
   * Forward one raw run event into the current run's dialog stream.
   *
   * Pure transport: the editor does not interpret these events, nor read the `'progress'` percent. The
   * dialog takes only the run LIFECYCLE from here; a tracked job's percent comes from JobRegistryService.
   */
  onAnalysisRunEvent(event: AnalysisRunEvent): void {
    this.runEvents$?.next(event);
  }

  /**
   * Minimize: fly a ghost of the dialog card toward the Activity Center bell, which is where the job
   * stays visible once the dialog is gone. The job itself is untouched (it stays tracked and keeps
   * polling); this handler is purely the visual hand-off.
   *
   * The bell is pinned with `inset-inline-start`, so its physical corner FLIPS between Hebrew (RTL, the
   * default) and English. `flyToActivityCenter` therefore measures the bell's live rect instead of aiming
   * at a hardcoded corner, and honours `prefers-reduced-motion` with a cross-fade.
   */
  onRunDialogMinimize(event: RunDialogMinimizeEvent): void {
    flyToActivityCenter(event.originRect);
  }

  /**
   * Reconcile the run-progress card to the unit on screen. The card is scoped to the BOOK, like the
   * Activity Center it minimizes into: a chapter or scene switch keeps a live run's card, because the
   * panel does not end its run on a context switch. It is cleared on a BOOK switch (book-scoped chrome
   * must not survive onto another book; the job stays in the Activity Center) and, on any context
   * change, when the card is terminal (a finished run for a unit the user left has nothing to say).
   *
   * ngDoCheck, keyed on the VALUE of the book/chapter/scene triple, because those fields have writers
   * outside any one reset site (SignalR handlers, chapter delete, `route.params`). The first pass only
   * records a baseline. The dialog owns its run state machine: this reads its `state` and only closes the
   * card; terminal-ness is read, never re-derived, since `(b) -> (c)` is the registry's call alone.
   */
  ngDoCheck(): void {
    // First, and outside the run-dialog key's early return: it answers a different question and must not
    // be skipped when that one has nothing to do.
    this.publishAmbientChapter();

    const bookId = this.bookId;
    const chapterId = this.selectedChapterId;
    const sceneId = this.selectedSceneId;
    const previous = this.lastRunDialogContext;
    if (previous
      && previous.bookId === bookId
      && previous.chapterId === chapterId
      && previous.sceneId === sceneId) {
      return;
    }
    this.lastRunDialogContext = { bookId, chapterId, sceneId };
    // Nothing to reconcile on the very first pass (no context was navigated away from) or while no card
    // is on screen.
    if (!previous || !this.runDialogOpen) return;
    if (previous.bookId !== bookId || this.runDialog?.state === 'terminal') {
      // Drop the card AND its stream, mirroring onAnalysisStarted's three writes in reverse. The run
      // itself is not cancelled: the panel owns that subscription, and a tracked job stays in the
      // registry (and so in the Activity Center) either way.
      this.runDialogOpen = false;
      this.runEvents$ = null;
      this.runDialogAnalysisType = '';
    }
  }

  /**
   * Publish the open chapter to {@link AmbientChapterService} for the assistant drawer.
   *
   * Runs from ngDoCheck, keyed on the VALUE of what is published, for the same reason as the run-dialog
   * reconcile: `selectedChapterId`, `reviewMode` and the chapter list each have several writers, and a
   * publish hung on each writer goes stale on the next one added, grounding answers in the wrong chapter.
   * The steady state is six comparisons and an early return; nothing is allocated unless a value moved.
   *
   * `reviewMode === 'review'` publishes a null chapter although `selectedChapterId` still holds one: that
   * mode shows the whole-book dashboard, so a question there must not ground in the chapter selected
   * before the switch. The chapter LIST is still published, so a clarifying question has chapters to offer.
   */
  private publishAmbientChapter(): void {
    const bookId = this.bookId;
    const chapters = this.book?.chapters ?? null;
    const chapterId = this.selectedChapterId;
    const reviewMode = this.reviewMode;
    const chapterCount = chapters?.length ?? 0;
    const revision = this.chapterListRevision;

    const previous = this.lastAmbientKey;
    if (previous
      && previous.bookId === bookId
      && previous.chapterId === chapterId
      && previous.reviewMode === reviewMode
      && previous.chapters === chapters
      && previous.chapterCount === chapterCount
      && previous.revision === revision) {
      return;
    }
    this.lastAmbientKey = { bookId, chapterId, reviewMode, chapters, chapterCount, revision };

    // No book id yet (the route param has not landed): there is no book to scope a snapshot to, and a
    // snapshot with the wrong book is worse than none. The book's own payload may still be in flight
    // below, which is why the list is allowed to be empty rather than the whole publish deferred - the
    // drawer needs the bookId-scoped null promptly so it stops carrying the previous book's chapter.
    if (!bookId) {
      this.ambientChapter.clear();
      return;
    }

    const open = reviewMode === 'review'
      ? null
      : (chapters?.find(c => c.id === chapterId) ?? null);

    this.ambientChapter.publish({
      bookId,
      openChapter: open ? { id: open.id, order: open.order, title: open.title } : null,
      chapters: (chapters ?? []).map(c => ({ id: c.id, order: c.order, title: c.title })),
    });
  }

  /** Save if needed, then navigate to books list. Used by the Back to books button. */
  goBackToBooks(): void {
    const navigate = () => this.router.navigate(['/books']);
    if (this.hasPendingChanges) this.saveCurrentDocument(navigate);
    else navigate();
  }

  goToImport(): void {
    if (!this.bookId) return;
    this.router.navigate(['/books', this.bookId, 'import']);
  }

  /**
   * Go to the export screen. Raised by the book dashboard.
   *
   * No explicit save, unlike {@link goBackToBooks}: leaving this route runs the canDeactivate guard,
   * which saves pending changes without asking and lets the navigation proceed even if the save fails.
   *
   * `kind` (the whole-book proofread row's annotated download) rides as `?kind=`, which the export screen
   * uses to bring that kind's row forward; absent for the plain entry points.
   */
  goToExport(kind?: string): void {
    if (!this.bookId) return;
    if (kind) {
      this.router.navigate(['/books', this.bookId, 'export'], { queryParams: { kind } });
      return;
    }
    this.router.navigate(['/books', this.bookId, 'export']);
  }

  /**
   * Open a served guide in the guide reader at `/help/:guideId`. Raised by the book dashboard.
   *
   * `lang` is the BOOK's language, chosen by the dashboard, so a link pressed inside a book keeps that
   * language; the reader itself stays Hebrew-default when nothing asks otherwise.
   *
   * No explicit save, like {@link goToExport}: leaving this route runs the canDeactivate guard, which
   * saves pending changes without asking.
   */
  goToGuide(target: { guideId: string; lang: 'he' | 'en' }): void {
    if (!target?.guideId) return;
    this.router.navigate(['/help', target.guideId], { queryParams: { lang: target.lang } });
  }

  onEditorCreated(): void {
    if (!this.docEditor) return;
    const ed = this.docEditor.documentEditor;
    const isRtl = this.editorDirection === 'rtl';
    ed.enableRtl = isRtl;
    if (isRtl) {
      ed.setDefaultParagraphFormat({ bidi: true });
      ed.setDefaultCharacterFormat({ bidi: true });
    }
    this.applyRtlToSelectionDeferred();
    this.initCustomToolbar();
    const target = this.pendingLoadTarget;
    if (target && this.selectedChapterId === target.chapterId) {
      this.pendingLoadTarget = null;
      if (target.sceneId) this.loadSceneContent(target.chapterId, target.sceneId);
      else this.loadChapterContent(target.chapterId);
    }
    // If the editor is (re)created while already in focus mode, fit the page to the frame.
    setTimeout(() => this.applyFocusFit(), 0);
  }

  /** The range of `event`, given on `before`, moved onto `after` when the text changed ahead of it. */
  private rangeInText(
    event: ApplyCorrectionEvent, before: string, after: string
  ): { startOffset?: number; endOffset?: number } {
    const range = { original: event.originalText ?? '', suggested: event.text, startOffset: event.startOffset, endOffset: event.endOffset };
    if (before && before !== after) this.suggestionAnchorService.carryAcrossEdit([range], before, after);
    return { startOffset: range.startOffset, endOffset: range.endOffset };
  }

  onApplyCorrection(event: ApplyCorrectionEvent): void {
    if (!this.docEditor?.documentEditor || !this.selectedChapterId) {
      event.notApplied?.();
      return;
    }
    try {
      // Text that will actually be applied to the document (normalized to stay
      // consistent with analysis offsets and plain-text views).
      const appliedText = normalizeTextForAnalysis(event.text);
      let sfdt = this.docEditor.documentEditor.serialize();
      // Always strip suggestion highlights/bookmarks before applying a correction so
      // the newly opened document does not retain stale highlight formatting.
      sfdt = this.sfdtService.stripHighlightFromSfdt(sfdt);
      // Offsets from proofread diff are in normalized document text; use currentDocumentPlainText for the slice
      const textFromSfdt = this.editorTextService.getTextFromSfdt(sfdt);
      const fallbackPlain = textFromSfdt || this.editorTextService.getPlainTextFromEditor(this.docEditor);
      // The kept text follows typing with a delay, and the document is rebuilt from it below: read it now, or the
      // words typed last are lost.
      const eventText = this.currentDocumentPlainText;
      this.refreshDocumentPlainText();
      const currentText =
        this.currentDocumentPlainText ||
        (fallbackPlain ? normalizeTextForAnalysis(fallbackPlain) : '');
      let { startOffset, endOffset } = this.rangeInText(event, eventText, currentText);
      if (event.originalText != null && !currentText) {
        // Nothing to replace: applying anyway would put the suggestion alone into an empty document.
        event.notApplied?.();
        return;
      }
      if (event.originalText != null && currentText) {
        const relocated = this.suggestionAnchorService.relocateOne(
          {
            original: event.originalText,
            suggested: event.text,
            startOffset,
            endOffset,
          },
          currentText
        );
        if (relocated.stale) {
          // Fallback for ad-hoc corrections (e.g. Redo) that only provide text
          // but no durable offsets/context: when relocateOne cannot uniquely
          // anchor the text (e.g. multiple identical occurrences without
          // context), fall back to a simple indexOf search so the correction
          // still applies instead of silently failing.
          const normalizedOriginal = normalizeTextForAnalysis(event.originalText);
          const idx = normalizedOriginal && currentText
            ? currentText.indexOf(normalizedOriginal)
            : -1;
          if (idx === -1) {
            console.warn(
              'Suggestion skipped: original text no longer found in current document.',
              'Original:', event.originalText
            );
            event.notApplied?.();
            return;
          }
          startOffset = idx;
          endOffset = idx + normalizedOriginal.length;
        } else {
          startOffset = relocated.relocatedStart;
          endOffset = relocated.relocatedEnd;
        }
      }

      let newSfdt: string;
      let correctedText = appliedText;
      if (startOffset != null && endOffset != null && currentText) {
        const newText =
          currentText.slice(0, startOffset) + appliedText + currentText.slice(endOffset);
        newSfdt = this.sfdtService.replacePlainTextInSfdt(
          sfdt,
          newText,
          this.editorDirection === 'rtl',
          startOffset,
          endOffset,
          appliedText.length
        );
        correctedText = newText;
        this._pendingScrollTarget = { startOffset, endOffset: startOffset + appliedText.length, originalText: appliedText };
        newSfdt = this.sfdtService.addBookmarkAtRange(newSfdt, startOffset, startOffset + appliedText.length, SCROLL_TARGET_BOOKMARK);
      } else {
        newSfdt = this.sfdtService.buildMinimalSfdt(appliedText);
      }

      this.isOpeningDocument = true;
      setTimeout(() => {
        const textBefore = this.currentDocumentPlainText;
        try {
          if (this.docEditor?.documentEditor && this.selectedChapterId) {
            this.docEditor.documentEditor.open(newSfdt);
            // The document holds the correction from here on, so text that cannot be read back is taken from
            // what was opened: the old text would report the correction as not applied.
            if (!this.refreshDocumentPlainText()) this.currentDocumentPlainText = correctedText;
            this.scheduleScrollToTarget();
            this.hasPendingChanges = true;
            this.contentChanged$.next();
            // After a correction, suggestion offsets may be stale; let the analysis panel
            // recompute and emit fresh ranges based on the updated document instead of
            // re-applying the previous highlight ranges directly.
            this.lastSuggestionRanges = [];
            if (this.bookId && !event.skipCreatingVersion) {
              const now = new Date();
              const timeLabel = now.toLocaleTimeString('en-US', {
                hour12: true,
                hour: 'numeric',
                minute: '2-digit',
                second: '2-digit'
              });
              const maxLen = 35;
              const trunc = (t: string) => (t.length <= maxLen ? t : t.slice(0, maxLen) + '…');
              const label =
                event.originalText != null
                  ? `Original: ${trunc(event.originalText)} → Suggested: ${trunc(appliedText)}`
                  : `After accept (${timeLabel})`;
              // Store the document state *before* the replacement so Revert restores original text.
              this.documentVersionService
                .create(this.bookId, this.selectedChapterId, sfdt, {
                  label,
                  sceneId: this.selectedSceneId ?? undefined,
                  analysisId: event.analysisId ?? undefined,
                  suggestionId: event.suggestionId ?? undefined,
                  originalText: event.originalText ?? undefined,
                  suggestedText: appliedText
                })
                .subscribe({ error: () => {} });
            }
          }
        } finally {
          this.isOpeningDocument = false;
          if (this.currentDocumentPlainText === textBefore) event.notApplied?.();
          else event.applied?.(this.currentDocumentPlainText);
        }
      }, 0);
    } catch (err) {
      console.error('Failed to apply correction', err);
      event.notApplied?.();
    }
  }

  onIssueHighlighted(_issue: LanguageIssue): void {
  }

  /**
   * A chapter link in the Book Dashboard was clicked: resolve it strictly by `chapterId` (an order
   * fallback opens the wrong chapter after a delete or reorder) and open it via {@link selectChapter}.
   *
   * Three producers share this one `openChapter` output: the Findings ledger chip, the Story Bible chip
   * and the stage spine. Only the ledger chip switches to Edit mode, keyed on `findingId`: its
   * `onAnchorClick` (book-review-findings.component.ts) is the one site that stamps `findingId`, in the
   * same statement pair that calls `reviseContext.set(...)`, and the surfaces that arms (the findings
   * checklist and addressing chip) render only in Edit mode. The other two arm nothing, and the
   * dashboard is mounted only in Review mode, so switching would unmount what the reader was reading.
   *
   * The passage scroll reuses the existing locate path: the excerpt is held until the chapter's document
   * opens (searching earlier hits the outgoing chapter), then passed to {@link selectRangeInEditor}. It is
   * best-effort: it misses wherever the API's excerpt is a paraphrase, not a quotation (see
   * {@link excerptSearchPhrase}), and a miss lands the reader at the chapter top.
   */
  onOpenChapterFromDashboard(anchor: FindingNavigationTarget): void {
    if (!this.book) return;
    const ch = this.book.chapters.find(c => c.id === anchor.chapterId) ?? null;
    if (!ch) {
      const isHe = this.editorDirection === 'rtl';
      alert(isHe
        ? 'הפרק לא נמצא - ייתכן שנמחק.'
        : 'Chapter not found - it may have been deleted.');
      return;
    }
    if (anchor.findingId) this.onReviewModeChange('edit');
    const phrase = excerptSearchPhrase(anchor.excerpt);
    // Set BEFORE selectChapter: the load is queued from inside it, and the chapter id stamped here is
    // what stops a hint from a previous click landing in whatever chapter is open when it finally runs.
    this.pendingExcerptNavigation = phrase ? { chapterId: ch.id, phrase } : null;
    this.selectChapter(ch);
  }

  /**
   * An evidence phrase waiting for its chapter's document to finish opening, stamped with that chapter.
   * It ends in exactly one of four ways: the next finding click overwrites it
   * ({@link onOpenChapterFromDashboard}, null included); its chapter's load settles it on every outcome
   * ({@link settlePendingExcerptNavigation}: opened, guarded out or failed); a scene opening in that
   * chapter settles it; a book change or teardown drops it ({@link clearPendingNavigationIntents}). A
   * path that leaves it armed makes a later, unrelated open of that chapter jump and take the caret.
   */
  private pendingExcerptNavigation: { chapterId: string; phrase: string } | null = null;

  /**
   * Settle the held evidence phrase for one attempt to open `chapterId`, and hand it to the existing
   * locate path only when that attempt actually put the chapter's document on screen.
   *
   * Always releases a phrase stamped with `chapterId`, `opened` or not: held past a failed load, it would
   * fire at an unrelated later navigation. A phrase stamped with a DIFFERENT chapter is left alone, so a
   * stale load landing late cannot disarm a hint just armed for the chapter now opening. `opened: false`
   * is a silent release (the scroll is best-effort; a miss lands at the chapter top).
   */
  private settlePendingExcerptNavigation(chapterId: string, opened: boolean): void {
    const pending = this.pendingExcerptNavigation;
    if (!pending || pending.chapterId !== chapterId) return;
    this.pendingExcerptNavigation = null;
    // Two staleness guards, keep both: this one alone knows which chapter the phrase is for;
    // `selectRangeInEditor` re-checks the document owner after its deferral, the only point late enough
    // to see a chapter switch.
    if (opened) this.selectRangeInEditor({ originalText: pending.phrase });
  }

  /**
   * The one place both navigation one-shots are dropped, called on a real book-id change
   * ({@link reconcilePendingFocusWithBook}) and on teardown ({@link ngOnDestroy}). Each intent is a
   * gesture about ONE book (a finding in its ledger, a phrase in its chapter text) and means nothing in
   * another. A new navigation intent joins this list.
   */
  private clearPendingNavigationIntents(): void {
    this.pendingOpenFindingId = null;
    this.pendingExcerptNavigation = null;
  }

  onRevertToVersion(versionId: string): void {
    if (!this.bookId || !this.selectedChapterId) return;
    this.documentVersionService.get(this.bookId, this.selectedChapterId, versionId).subscribe({
      next: (detail) => {
        let sfdt = detail.contentSfdt;
        if (sfdt) sfdt = this.sfdtService.ensureSfdtRtl(sfdt, this.editorDirection === 'rtl');
        if (!this.docEditor?.documentEditor || !sfdt) return;
        this.isOpeningDocument = true;
        setTimeout(() => {
          try {
            if (this.docEditor?.documentEditor) {
              this.docEditor.documentEditor.open(sfdt!);
              this.hasPendingChanges = true;
              this.contentChanged$.next();
              this.refreshDocumentPlainText();
              this.applySuggestionHighlights([]);
              this.saveCurrentDocument();
              // When this version was created from Accept suggestion, mark the linked suggestion
              // as Reverted; prefer SuggestionId when present, and fall back to text-based matching
              // for legacy versions that predate SuggestionId.
              const analysisId = detail.analysisResultId ?? detail.analysisId;
              if (this.analysisPanel && analysisId) {
                if (detail.suggestionId) {
                  this.analysisPanel.markSuggestionReverted(analysisId, detail.originalText ?? '', detail.suggestedText ?? '', detail.suggestionId);
                } else if (detail.originalText && detail.suggestedText) {
                  this.analysisPanel.markSuggestionReverted(analysisId, detail.originalText, detail.suggestedText);
                }
              }
            }
          } finally {
            this.isOpeningDocument = false;
          }
        }, 0);
      },
      error: () => {}
    });
  }

  /**
   * Scroll the editor into view and select the text range for the suggestion.
   *
   * Navigation priority:
   *  1. selectBookmark() -- first-class Syncfusion anchor, survives edits.
   *  2. Offset-based selection via plainOffsetToSfdtPosition (fallback for suggestions without IDs).
   *  3. searchModule.find() (last resort).
   *
   * All three run a frame plus 150ms after the request, so the editor may hold another document by then.
   * The intended document is captured on entry and re-checked inside `doSelect`; a mismatch returns
   * silently (best-effort: the reader stays where they are).
   */
  selectRangeInEditor(payload: { suggestionId?: string; startOffset?: number; endOffset?: number; originalText?: string }): void {
    const editor = this.docEditor?.documentEditor;
    if (!editor) return;

    const originalText = payload.originalText?.trim();

    // Captured at REQUEST time: the bookmark, offsets and phrase were resolved against the document open
    // now, which the owner pair names. Reading these inside `doSelect` would compare drifted state with
    // itself and always pass.
    const intendedChapterId = this.documentOwnerChapterId;
    const intendedSceneId = this.documentOwnerSceneId;

    const doSelect = (): void => {
      // Re-check before ALL three paths: a stale offset range or bookmark in another document selects
      // arbitrary prose and takes the caret. The owner arm catches a switch whose load has LANDED; the
      // selection arm catches one still in flight (`selectedChapterId` moves on click, the owner only when
      // the load completes). Same owner-vs-selection guard as `saveCurrentDocument`. The return skips
      // navigation only: `doSelect` sets no flag, timer or one-shot.
      if (
        this.documentOwnerChapterId !== intendedChapterId ||
        this.documentOwnerSceneId !== intendedSceneId ||
        this.selectedChapterId !== intendedChapterId ||
        this.selectedSceneId !== intendedSceneId
      ) {
        return;
      }
      try {
        // Primary: bookmark-based navigation (precise, survives user edits).
        if (payload.suggestionId && editor.selection?.selectBookmark) {
          const bmName = suggestionBookmarkName(payload.suggestionId);
          try {
            editor.selection.selectBookmark(bmName);
            if (editor.selection.text?.length) {
              editor.focusIn();
              return;
            }
          } catch {
            // Bookmark not found or API error -- fall through to offset-based path.
          }
        }

        // Fallback 1: offset-based selection mapped to SFDT hierarchical positions.
        const { startOffset, endOffset } = payload;
        if (startOffset != null && endOffset != null && endOffset > startOffset) {
          try {
            const sfdt = editor.serialize();
            const startPos = this.sfdtService.plainOffsetToSfdtPosition(sfdt, startOffset);
            const endPos = this.sfdtService.plainOffsetToSfdtPosition(sfdt, endOffset);
            if (startPos && endPos && editor.selection?.select) {
              editor.selection.select(startPos, endPos);
              const selected = editor.selection.text || '';
              if (selected.length > 0) {
                editor.focusIn();
                return;
              }
            }
          } catch {
            // Ignore offset selection failures and continue to search-based fallback.
          }
        }

        // Fallback 2: search API (last resort -- may land on wrong occurrence).
        const searchModule = (editor as unknown as { searchModule?: { find: (text: string) => { startOffset: string; endOffset: string } | null; navigate: (r: { startOffset: string; endOffset: string }) => void } }).searchModule;
        if (originalText && searchModule?.find && searchModule?.navigate) {
          const result = searchModule.find(originalText);
          if (result?.startOffset != null && result?.endOffset != null) {
            searchModule.navigate(result);
            editor.focusIn();
            return;
          }
        }
      } catch {
        // ignore
      }
    };

    const el = this.docEditor?.element;
    if (el instanceof HTMLElement) {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    requestAnimationFrame(() => {
      setTimeout(doSelect, 150);
    });
  }

  /**
   * Apply or clear visible highlights in the document for proofread suggestion ranges.
   * Skips when isOpeningDocument is true (another open is already pending, e.g. from
   * onApplyCorrection) to avoid overwriting corrected content with stale SFDT.
   */
  applySuggestionHighlights(ranges: { suggestionId?: string; startOffset: number; endOffset: number }[]): void {
    const editor = this.docEditor?.documentEditor;
    if (!editor || !this.selectedChapterId) return;

    this.lastSuggestionRanges = ranges.slice();

    if (this.isOpeningDocument) return;

    try {
      let sfdt = editor.serialize();
      sfdt = this.sfdtService.stripHighlightFromSfdt(sfdt);

      if (ranges.length > 0) {
        let docLen = this.currentDocumentPlainText.length;
        if (!docLen) {
          const fromSfdt = this.editorTextService.getTextFromSfdt(sfdt);
          const fallback = fromSfdt || this.editorTextService.getPlainTextFromEditor(this.docEditor);
          if (fallback) {
            docLen = normalizeTextForAnalysis(fallback).length;
          }
        }
        const validRanges = docLen
          ? ranges.filter(({ startOffset, endOffset }) => {
              const spanLen = endOffset - startOffset;
              return spanLen < docLen * 0.9;
            })
          : ranges;
        sfdt = this.sfdtService.applyHighlightRangesToSfdt(sfdt, validRanges);
      }

      if (this._pendingScrollTarget) {
        sfdt = this.sfdtService.addBookmarkAtRange(
          sfdt,
          this._pendingScrollTarget.startOffset,
          this._pendingScrollTarget.endOffset,
          SCROLL_TARGET_BOOKMARK
        );
      }

      this.isOpeningDocument = true;
      setTimeout(() => {
        try {
          if (this.docEditor?.documentEditor && this.selectedChapterId) {
            this.docEditor.documentEditor.open(sfdt);
            this.scheduleScrollToTarget();
          }
        } finally {
          this.isOpeningDocument = false;
        }
      }, 0);
    } catch {
      // ignore
    }
  }

  /** Receive scroll target from analysis panel (e.g. after dismiss) so next open stays on that word. */
  onScrollTargetChange(target: { startOffset: number; endOffset: number; originalText?: string }): void {
    this._pendingScrollTarget = target;
  }

  /**
   * Debounced scroll: each editor.open() call resets a 300ms timer. When the timer
   * fires (no more opens for 300ms), select the temporary _scroll_target bookmark
   * that was injected into the SFDT before the last editor.open(). This is more
   * reliable than offset-based or search-based selection because the bookmark
   * survives SFDT restructuring (inline splitting, highlight nodes).
   */
  private scheduleScrollToTarget(): void {
    if (!this._pendingScrollTarget) return;
    if (this._scrollSettleTimer) clearTimeout(this._scrollSettleTimer);
    this._scrollSettleTimer = setTimeout(() => {
      this._scrollSettleTimer = null;
      this._pendingScrollTarget = null;
      const editor = this.docEditor?.documentEditor;
      if (!editor) return;
      try {
        editor.selection.selectBookmark(SCROLL_TARGET_BOOKMARK);
        editor.focusIn();
      } catch {
        // Bookmark not found — nothing to scroll to.
      }
    }, 300);
  }

  private resetScrollTarget(): void {
    this._pendingScrollTarget = null;
    if (this._scrollSettleTimer) {
      clearTimeout(this._scrollSettleTimer);
      this._scrollSettleTimer = null;
    }
  }


  /**
   * Update currentDocumentPlainText from the editor content (for analysis panel). Call before run so diff uses
   * latest text. An emptied document is an empty text; false means the text could not be read and the last one stays.
   */
  refreshDocumentPlainText(): boolean {
    const text = this.editorTextService.refreshDocumentPlainText(this.docEditor, this.selectedChapterId);
    if (text == null) return false;
    this.currentDocumentPlainText = text;
    return true;
  }

  private initCustomToolbar(): void {
    this.destroyCustomToolbar();
    const ed = this.docEditor?.documentEditor;
    if (!ed) return;

    const fontFamilies = [
      'Algerian', 'Arial', 'Calibri', 'Cambria', 'Cambria Math', 'Candara',
      'Courier New', 'Georgia', 'Impact', 'Segoe Print', 'Segoe Script',
      'Segoe UI', 'Symbol', 'Times New Roman', 'Verdana', 'Wingdings'
    ];
    const fontSizes = [
      '8', '9', '10', '11', '12', '14', '16', '18', '20',
      '22', '24', '26', '28', '36', '48', '72', '96'
    ];

    this.initializeHighlightColorElement();

    const highlightMainDiv = createElement('div', {
      id: 'DocumentEditor_font_properties_color',
      className: 'e-de-font-clr-picker e-de-ctnr-group-btn',
      styles: 'display:inline-flex;'
    });
    this.highlightColorSplitBtn = this.createHighlightColorSplitButton(
      'DocumentEditor_highlightColor', 34.5, highlightMainDiv
    );
    classList(
      this.highlightColorSplitBtn.element.nextElementSibling!.firstElementChild!,
      ['e-de-ctnr-highlight', 'e-icons'], ['e-caret']
    );
    this._highlightColorInputElement = this.highlightColorSplitBtn.element.firstChild as HTMLElement;

    this._imagePicker = createElement('input', {
      attrs: { type: 'file', accept: '.jpg,.jpeg,.png,.bmp,.svg' },
      className: 'e-de-ctnr-file-picker'
    }) as HTMLInputElement;
    this._onImagePickerChangeHandler = () => this.onImagePickerChange();
    EventHandler.add(this._imagePicker, 'change', this._onImagePickerChangeHandler, this);

    this.fontFamilyCombo = new ComboBox({
      dataSource: fontFamilies,
      width: 120,
      index: 2,
      allowCustom: true,
      change: (args: any) => this.onFontFamilyChange(args),
      showClearButton: false,
    });

    this.fontSizeCombo = new ComboBox({
      dataSource: fontSizes,
      width: 80,
      allowCustom: true,
      index: 2,
      change: (args: any) => this.onFontSizeChange(args),
      showClearButton: false,
    });

    this.customToolbar = new EjToolbar({
      clicked: (arg: any) => this.onToolbarButtonClick(arg),
      items: [
        { prefixIcon: 'e-de-ctnr-bold e-icons', tooltipText: 'Bold', id: 'bold' },
        { prefixIcon: 'e-de-ctnr-italic e-icons', tooltipText: 'Italic', id: 'italic' },
        { prefixIcon: 'e-de-ctnr-underline e-icons', tooltipText: 'Underline', id: 'underline' },
        { type: 'Separator' },
        {
          type: 'Input',
          template: (this.fontColorPicker = new ColorPicker({
            value: '#000000',
            showButtons: true,
            change: (args: any) => this.onFontColorChange(args),
          })),
        },
        { type: 'Input', template: this.fontFamilyCombo },
        { type: 'Input', template: this.fontSizeCombo },
        { type: 'Separator' },
        { prefixIcon: 'e-de-ctnr-alignleft e-icons', tooltipText: 'Align Left', id: 'AlignLeft' },
        { prefixIcon: 'e-de-ctnr-aligncenter e-icons', tooltipText: 'Align Center', id: 'AlignCenter' },
        { prefixIcon: 'e-de-ctnr-alignright e-icons', tooltipText: 'Align Right', id: 'AlignRight' },
        { type: 'Separator' },
        { prefixIcon: 'e-de-ctnr-undo', tooltipText: 'Undo', id: 'Undo' },
        { prefixIcon: 'e-de-ctnr-redo', tooltipText: 'Redo', id: 'Redo' },
        { type: 'Separator' },
        { tooltipText: 'Text Highlight color', id: 'HighlightColor' },
        { prefixIcon: 'e-de-ctnr-increaseindent e-icons', tooltipText: 'Increase Indent', id: 'IncreaseIndent' },
        { prefixIcon: 'e-de-ctnr-decreaseindent e-icons', tooltipText: 'Decrease Indent', id: 'DecreaseIndent' },
        { type: 'Separator' },
        { prefixIcon: 'e-de-ctnr-bullets e-icons', tooltipText: 'Bullets', id: 'BulletList' },
        { prefixIcon: 'e-de-ctnr-numbering e-icons', tooltipText: 'Numbering', id: 'NumberedList' },
        { type: 'Separator' },
        { prefixIcon: 'e-btn-icon e-icons e-de-ctnr-image e-icon-left', tooltipText: 'Insert inline picture from a file', id: 'InsertImage' },
        { prefixIcon: 'e-de-ctnr-table', tooltipText: 'Insert a table into the document', id: 'InsertTable' },
        { prefixIcon: 'e-de-cnt-cmt-add', tooltipText: 'Add comment', id: 'Comments' },
        { prefixIcon: 'e-de-cnt-track', tooltipText: 'Track Changes', id: 'TrackChanges' },
        { prefixIcon: 'e-de-ctnr-find', tooltipText: 'Find Text', id: 'Find' },
      ]
    });
    this.customToolbar.appendTo('#custom-toolbar');

    this._imageDropdown = new DropDownButton({
      items: [{ text: 'Upload from computer', id: 'imageLocal', iconCss: 'e-icons e-de-ctnr-upload' }],
      cssClass: 'e-de-toolbar-btn-first e-caret-hide',
      select: (args: any) => this.imageSelect(args)
    });
    this._imageDropdown.appendTo('#InsertImage');

    this._bulletListDropdown = new DropDownButton({
      items: [
        { text: 'None' }, { text: 'Dot' }, { text: 'Circle' },
        { text: 'Square' }, { text: 'Flower' }, { text: 'Arrow' }, { text: 'Tick' }
      ],
      select: (args: any) => this.bulletListAction(args)
    });
    this._bulletListDropdown.appendTo('#BulletList');

    this._numberedListDropdown = new DropDownButton({
      items: [
        { text: 'None' }, { text: 'NumberDot' }, { text: 'UpRoman' },
        { text: 'UpLetter' }, { text: 'LowLetter' }, { text: 'LowRoman' }
      ],
      select: (args: any) => this.numberListAction(args)
    });
    this._numberedListDropdown.appendTo('#NumberedList');

    const hcEl = document.getElementById('HighlightColor');
    if (hcEl) hcEl.appendChild(highlightMainDiv);

    ed.addEventListener('selectionChange', this._onEditorSelectionChange);
    ed.addEventListener('documentChange', this._onEditorDocumentChange);
  }

  private destroyCustomToolbar(): void {
    const ed = this.docEditor?.documentEditor;
    if (ed) {
      try { ed.removeEventListener('selectionChange', this._onEditorSelectionChange); } catch { /* ignore */ }
      try { ed.removeEventListener('documentChange', this._onEditorDocumentChange); } catch { /* ignore */ }
    }
    try {
      if (this._highlightColorElement && this._onHighlightColorClickHandler) {
        const clickable = this._highlightColorElement.querySelectorAll('.e-de-ctnr-hglt-btn, #noColorDiv');
        clickable.forEach(el => {
          EventHandler.remove(el as HTMLElement, 'click', this._onHighlightColorClickHandler as any);
        });
      }
    } catch { /* ignore */ }
    try {
      this._highlightColorElement?.remove();
    } catch { /* ignore */ }
    try { this.highlightColorSplitBtn?.destroy(); } catch { /* ignore */ }
    try { this.fontFamilyCombo?.destroy(); } catch { /* ignore */ }
    try { this.fontSizeCombo?.destroy(); } catch { /* ignore */ }
    try { this.fontColorPicker?.destroy(); } catch { /* ignore */ }
    try {
      if (this._imagePicker && this._onImagePickerChangeHandler) {
        EventHandler.remove(this._imagePicker, 'change', this._onImagePickerChangeHandler);
      }
    } catch { /* ignore */ }
    try { this._imageDropdown?.destroy(); } catch { /* ignore */ }
    try { this._bulletListDropdown?.destroy(); } catch { /* ignore */ }
    try { this._numberedListDropdown?.destroy(); } catch { /* ignore */ }
    try { this.customToolbar?.destroy(); } catch { /* ignore */ }
    this.customToolbar = null;
    this.fontFamilyCombo = null;
    this.fontSizeCombo = null;
    this.fontColorPicker = null;
    this.highlightColorSplitBtn = null;
    this._highlightColorElement = null;
    this._onHighlightColorClickHandler = null;
    this._highlightColorInputElement = null;
    this._imagePicker = null;
    this._onImagePickerChangeHandler = null;
    this._imageDropdown = null;
    this._bulletListDropdown = null;
    this._numberedListDropdown = null;
  }

  private onToolbarButtonClick(arg: any): void {
    const ed = this.docEditor?.documentEditor;
    if (!ed) return;
    switch (arg.item.id) {
      case 'bold':
        ed.editor.toggleBold();
        break;
      case 'italic':
        ed.editor.toggleItalic();
        break;
      case 'underline':
        ed.editor.toggleUnderline('Single');
        break;
      case 'AlignLeft':
        ed.editor.toggleTextAlignment('Left');
        break;
      case 'AlignRight':
        ed.editor.toggleTextAlignment('Right');
        break;
      case 'AlignCenter':
        ed.editor.toggleTextAlignment('Center');
        break;
      case 'Undo':
        ed.editorHistory.undo();
        break;
      case 'Redo':
        ed.editorHistory.redo();
        break;
      case 'IncreaseIndent':
        ed.editor.increaseIndent();
        break;
      case 'DecreaseIndent':
        ed.editor.decreaseIndent();
        break;
      case 'InsertTable':
        ed.showDialog('Table');
        break;
      case 'Comments':
        (ed.editor as any).isUserInsert = true;
        ed.editor.insertComment('');
        (ed.editor as any).isUserInsert = false;
        break;
      case 'TrackChanges':
        ed.enableTrackChanges = !ed.enableTrackChanges;
        this.toggleTrackChangesButton();
        break;
      case 'Find':
        ed.showOptionsPane();
        break;
    }
  }

  private onFontFamilyChange(args: any): void {
    const ed = this.docEditor?.documentEditor;
    if (!ed || !args?.isInteracted) return;
    ed.selection.characterFormat.fontFamily = args.value;
    ed.focusIn();
  }

  private onFontSizeChange(args: any): void {
    const ed = this.docEditor?.documentEditor;
    if (!ed || !args?.isInteracted) return;
    const raw = args?.value;
    const parsed = typeof raw === 'number' ? raw : parseFloat(String(raw));
    if (!Number.isFinite(parsed)) return;
    ed.selection.characterFormat.fontSize = parsed;
    ed.focusIn();
  }

  private onFontColorChange(args: any): void {
    const ed = this.docEditor?.documentEditor;
    if (!ed) return;
    ed.selection.characterFormat.fontColor = args.currentValue.hex;
    ed.focusIn();
  }

  private onToolbarSelectionChange(): void {
    const ed = this.docEditor?.documentEditor;
    if (!ed?.selection) return;

    this.enableDisableFontOptions();

    const pf = ed.selection.paragraphFormat;
    for (const id of ['AlignLeft', 'AlignCenter', 'AlignRight']) {
      document.getElementById(id)?.classList.remove('e-btn-toggle');
    }
    if (pf.textAlignment === 'Left') {
      document.getElementById('AlignLeft')?.classList.add('e-btn-toggle');
    } else if (pf.textAlignment === 'Right') {
      document.getElementById('AlignRight')?.classList.add('e-btn-toggle');
    } else if (pf.textAlignment === 'Center') {
      document.getElementById('AlignCenter')?.classList.add('e-btn-toggle');
    }

    const selHighlight = ed.selection.characterFormat
      .highlightColor as HighlightColor | null | undefined;
    if (this._highlightColorInputElement) {
      const cssColor = this.getCssColorForHighlight(selHighlight);
      this._appliedHighlightColor = cssColor;
      this._highlightColorInputElement.style.backgroundColor = cssColor;
    }
    this.applyHighlightColorAsBackground(selHighlight ?? 'NoColor');

    if (this.fontFamilyCombo && ed.selection.characterFormat.fontFamily) {
      this.fontFamilyCombo.value = ed.selection.characterFormat.fontFamily;
    }
    if (this.fontSizeCombo && ed.selection.characterFormat.fontSize) {
      this.fontSizeCombo.value = ed.selection.characterFormat.fontSize.toString();
    }
    if (this.fontColorPicker && ed.selection.characterFormat.fontColor) {
      this.fontColorPicker.value = ed.selection.characterFormat.fontColor;
    }
  }

  private enableDisableFontOptions(): void {
    const ed = this.docEditor?.documentEditor;
    if (!ed?.selection) return;
    const cf = ed.selection.characterFormat;
    const properties = [cf.bold, cf.italic, cf.underline];
    const ids = ['bold', 'italic', 'underline'];
    for (let i = 0; i < properties.length; i++) {
      this.changeActiveState(properties[i], ids[i]);
    }
  }

  private changeActiveState(property: any, btnId: string): void {
    const btn = document.getElementById(btnId);
    if (!btn) return;
    if (
      (typeof property === 'boolean' && property) ||
      (typeof property === 'string' && property !== 'None')
    ) {
      btn.classList.add('e-btn-toggle');
    } else {
      btn.classList.remove('e-btn-toggle');
    }
  }

  private enableDisableUndoRedo(): void {
    const ed = this.docEditor?.documentEditor;
    if (!ed) return;
    const undoBtn = document.getElementById('Undo');
    if (undoBtn) {
      if (ed.editorHistory.canUndo()) undoBtn.classList.remove('e-overlay');
      else undoBtn.classList.add('e-overlay');
    }
    const redoBtn = document.getElementById('Redo');
    if (redoBtn) {
      if (ed.editorHistory.canRedo()) redoBtn.classList.remove('e-overlay');
      else redoBtn.classList.add('e-overlay');
    }
  }

  private toggleTrackChangesButton(): void {
    const ed = this.docEditor?.documentEditor;
    if (!ed) return;
    const el = document.getElementById('TrackChanges');
    if (!el) return;
    if (ed.enableTrackChanges) {
      classList(el, ['e-btn-toggle'], []);
    } else {
      classList(el, [], ['e-btn-toggle']);
    }
  }

  private initializeHighlightColorElement(): void {
    if (!this._onHighlightColorClickHandler) {
      this._onHighlightColorClickHandler = (e: Event) => this.onHighlightColor(e);
    }
    this._highlightColorElement = createElement('div', {
      styles: 'display:none;width:157px',
      className: 'e-de-cntr-highlight-pane'
    });
    const colors: { bg: string; id: string }[] = [
      { bg: '#ffff00', id: 'yellowDiv' },
      { bg: '#00ff00', id: 'brightGreenDiv' },
      { bg: '#00ffff', id: 'turquoiseDiv' },
      { bg: '#ff00ff', id: 'hotPinkDiv' },
      { bg: '#0000ff', id: 'blueDiv' },
      { bg: '#ff0000', id: 'redDiv' },
      { bg: '#000080', id: 'darkBlueDiv' },
      { bg: '#008080', id: 'tealDiv' },
      { bg: '#008000', id: 'greenDiv' },
      { bg: '#800080', id: 'violetDiv' },
      { bg: '#800000', id: 'darkRedDiv' },
      { bg: '#808000', id: 'darkYellowDiv' },
      { bg: '#808080', id: 'gray50Div' },
      { bg: '#c0c0c0', id: 'gray25Div' },
      { bg: '#000000', id: 'blackDiv' },
    ];
    for (const c of colors) {
      const div = createElement('div', {
        className: 'e-de-ctnr-hglt-btn', id: c.id
      }) as HTMLDivElement;
      div.style.backgroundColor = c.bg;
      this._highlightColorElement.appendChild(div);
      EventHandler.add(div, 'click', this._onHighlightColorClickHandler as any);
    }
    const nocolor = createElement('div', { className: 'e-hglt-no-color' });
    this._highlightColorElement.appendChild(nocolor);
    const nocolorDiv = createElement('div', {
      styles: 'width:24px;height:24px;background-color:#ffffff;margin:3px;',
      id: 'noColorDiv'
    });
    nocolor.appendChild(nocolorDiv);
    const nocolorLabel = createElement('div', {
      innerHTML: 'No color',
      className: 'e-de-ctnr-hglt-no-color'
    });
    nocolor.appendChild(nocolorLabel);
    EventHandler.add(nocolorDiv as HTMLElement, 'click', this._onHighlightColorClickHandler as any);
  }

  private createHighlightColorSplitButton(
    id: string, _width: number, divElement: HTMLElement
  ): SplitButton {
    const buttonEl = createElement('button', {
      id, attrs: { type: 'button' }
    }) as HTMLButtonElement;
    divElement.appendChild(buttonEl);
    const splitBtn = new SplitButton({
      cssClass: 'e-de-btn-hghlclr',
      iconCss: 'e-de-ctnr-hglt-color',
      target: this._highlightColorElement!,
      close: () => {
        if (this._highlightColorElement) this._highlightColorElement.style.display = 'none';
      },
      beforeOpen: () => {
        if (this._highlightColorElement) this._highlightColorElement.style.display = 'block';
      }
    });
    splitBtn.appendTo(buttonEl);
    splitBtn.click = () => {
      if (this._highlightColorInputElement) {
        this.applyHighlightColor(this._highlightColorInputElement.style.backgroundColor);
      }
    };
    (splitBtn.element.firstChild as HTMLElement).style.backgroundColor = 'rgb(255, 255, 0)';
    return splitBtn;
  }

  private onHighlightColor(event: any): void {
    const ed = this.docEditor?.documentEditor;
    if (!ed?.selection) return;
    this.applyHighlightColor(event.currentTarget.style.backgroundColor);
    this.highlightColorSplitBtn?.toggle();
  }

  private applyHighlightColor(color: string): void {
    const ed = this.docEditor?.documentEditor;
    if (!ed) return;
    this._appliedHighlightColor = color;
    const hlColor = this.getHighlightColor(color);
    if (hlColor === 'NoColor') {
      ed.selection.characterFormat.highlightColor = null as any;
    } else {
      ed.selection.characterFormat.highlightColor = hlColor as HighlightColor;
    }
    if (this._highlightColorInputElement) {
      this._highlightColorInputElement.style.backgroundColor = this._appliedHighlightColor;
    }
    ed.focusIn();
  }

  private getHighlightColor(color: string): HighlightColor {
    switch (color) {
      case 'rgb(255, 255, 0)': return 'Yellow';
      case 'rgb(0, 255, 0)': return 'BrightGreen';
      case 'rgb(0, 255, 255)': return 'Turquoise';
      case 'rgb(255, 0, 255)': return 'Pink';
      case 'rgb(0, 0, 255)': return 'Blue';
      case 'rgb(255, 0, 0)': return 'Red';
      case 'rgb(0, 0, 128)': return 'DarkBlue';
      case 'rgb(0, 128, 128)': return 'Teal';
      case 'rgb(0, 128, 0)': return 'Green';
      case 'rgb(128, 0, 128)': return 'Violet';
      case 'rgb(128, 0, 0)': return 'DarkRed';
      case 'rgb(128, 128, 0)': return 'DarkYellow';
      case 'rgb(128, 128, 128)': return 'Gray50';
      case 'rgb(192, 192, 192)': return 'Gray25';
      case 'rgb(0, 0, 0)': return 'Black';
      default: return 'NoColor';
    }
  }

  private getCssColorForHighlight(color: HighlightColor | null | undefined): string {
    switch (color) {
      case 'Yellow': return 'rgb(255, 255, 0)';
      case 'BrightGreen': return 'rgb(0, 255, 0)';
      case 'Turquoise': return 'rgb(0, 255, 255)';
      case 'Pink': return 'rgb(255, 0, 255)';
      case 'Blue': return 'rgb(0, 0, 255)';
      case 'Red': return 'rgb(255, 0, 0)';
      case 'DarkBlue': return 'rgb(0, 0, 128)';
      case 'Teal': return 'rgb(0, 128, 128)';
      case 'Green': return 'rgb(0, 128, 0)';
      case 'Violet': return 'rgb(128, 0, 128)';
      case 'DarkRed': return 'rgb(128, 0, 0)';
      case 'DarkYellow': return 'rgb(128, 128, 0)';
      case 'Gray50': return 'rgb(128, 128, 128)';
      case 'Gray25': return 'rgb(192, 192, 192)';
      case 'Black': return 'rgb(0, 0, 0)';
      case 'NoColor':
        return 'rgb(255, 255, 255)';
      default:
        return this._appliedHighlightColor || 'rgb(255, 255, 0)';
    }
  }

  private applyHighlightColorAsBackground(color: HighlightColor): void {
    if (!this._highlightColorElement) return;
    this.removeSelectedColorDiv();
    const colorMap: Record<string, string> = {
      'NoColor': 'noColorDiv', 'Yellow': 'yellowDiv', 'BrightGreen': 'brightGreenDiv',
      'Turquoise': 'turquoiseDiv', 'Pink': 'hotPinkDiv', 'Blue': 'blueDiv',
      'Red': 'redDiv', 'DarkBlue': 'darkBlueDiv', 'Teal': 'tealDiv',
      'Green': 'greenDiv', 'Violet': 'violetDiv', 'DarkRed': 'darkRedDiv',
      'DarkYellow': 'darkYellowDiv', 'Gray50': 'gray50Div', 'Gray25': 'gray25Div',
      'Black': 'blackDiv'
    };
    const divId = colorMap[color as string];
    if (divId) {
      this._highlightColorElement.querySelector('#' + divId)?.classList.add('e-color-selected');
    }
  }

  private removeSelectedColorDiv(): void {
    if (!this._highlightColorElement) return;
    const allIds = [
      'noColorDiv', 'yellowDiv', 'brightGreenDiv', 'turquoiseDiv', 'hotPinkDiv',
      'blueDiv', 'redDiv', 'darkBlueDiv', 'tealDiv', 'greenDiv', 'violetDiv',
      'darkRedDiv', 'darkYellowDiv', 'gray50Div', 'gray25Div', 'blackDiv'
    ];
    for (const id of allIds) {
      this._highlightColorElement.querySelector('#' + id)?.classList.remove('e-color-selected');
    }
  }

  private bulletListAction(args: any): void {
    const ed = this.docEditor?.documentEditor;
    if (!ed) return;
    switch (args.item.text) {
      case 'None': ed.editor.clearList(); break;
      case 'Dot': ed.editor.applyBullet(String.fromCharCode(61623), 'Symbol'); break;
      case 'Circle': ed.editor.applyBullet(String.fromCharCode(61551) + String.fromCharCode(32), 'Symbol'); break;
      case 'Square': ed.editor.applyBullet(String.fromCharCode(61607), 'Wingdings'); break;
      case 'Flower': ed.editor.applyBullet(String.fromCharCode(61558), 'Wingdings'); break;
      case 'Arrow': ed.editor.applyBullet(String.fromCharCode(61656), 'Wingdings'); break;
      case 'Tick': ed.editor.applyBullet(String.fromCharCode(61692), 'Wingdings'); break;
    }
    setTimeout(() => ed.focusIn(), 30);
  }

  private numberListAction(args: any): void {
    const ed = this.docEditor?.documentEditor;
    if (!ed) return;
    const fmt = this.getLevelFormatNumber();
    switch (args.item.text) {
      case 'None': ed.editor.clearList(); break;
      case 'NumberDot': ed.editor.applyNumbering(fmt, 'Arabic'); break;
      case 'UpRoman': ed.editor.applyNumbering(fmt, 'UpRoman'); break;
      case 'UpLetter': ed.editor.applyNumbering(fmt, 'UpLetter'); break;
      case 'LowLetter': ed.editor.applyNumbering(fmt, 'LowLetter'); break;
      case 'LowRoman': ed.editor.applyNumbering(fmt, 'LowRoman'); break;
    }
    setTimeout(() => ed.focusIn(), 30);
  }

  private getLevelFormatNumber(): string {
    const ed = this.docEditor?.documentEditor;
    if (!ed) return '%1.';
    const rawLevel = ed.selection.paragraphFormat.listLevelNumber;
    const level =
      typeof rawLevel === 'number' && Number.isFinite(rawLevel) && rawLevel > 0
        ? rawLevel
        : 0;
    return '%' + (level + 1) + '.';
  }

  private imageSelect(args: any): void {
    if (args.item.id === 'imageLocal' && this._imagePicker) {
      this._imagePicker.value = '';
      this._imagePicker.click();
    }
    setTimeout(() => this.docEditor?.documentEditor?.focusIn(), 30);
  }

  private onImagePickerChange(): void {
    if (!this._imagePicker?.files?.length) return;
    const file = this._imagePicker.files[0];
    const reader = new FileReader();
    reader.onload = () => {
      this.docEditor?.documentEditor?.editor.insertImage(reader.result as string);
    };
    reader.readAsDataURL(file);
  }
}
