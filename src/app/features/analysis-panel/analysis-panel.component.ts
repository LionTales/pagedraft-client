import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, EventEmitter, Input, OnChanges, OnInit, OnDestroy, Output, SimpleChanges } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Subscription, combineLatest, forkJoin } from 'rxjs';
import { ANALYSIS_TYPE_LABELS, ANALYSIS_TYPES, STARTABLE_ANALYSIS_TYPES, AnalysisResultDto, AnalysisSuggestion, AnalysisSuggestionDto, SuggestionOutcome, isConsistencySuggestion, isSetAsideOutcome } from '../../core/models/analysis';
import { BookAiTierDto } from '../../core/models/book';
import { fixedTierState, refusalAfter, tierRowFor } from '../../core/utils/fixed-tier';
import { proofreadUnavailableText } from '../../shared/tier-toggle/tier-toggle.component';
import { BookStyleBaselineStatusDto } from '../../core/models/style-baseline';
import { analysisTypeLabelFor, runChromeLang, runString } from '../../core/i18n/run-strings';
import { proofreadString } from '../../core/i18n/proofread-strings';
import { AiTierService } from '../../core/services/ai-tier.service';
import { AnalysisService } from '../../core/services/analysis.service';
import { StyleBaselineService } from '../../core/services/style-baseline.service';
import { HebrewStyleService } from '../../core/services/hebrew-style.service';
import {
  AnalysisJobContext,
  JobRegistryService,
  TrackedJob,
  isTerminal,
  jobMatchesAnalysisContext,
  normalizeLang,
} from '../../core/services/job-registry.service';
import { ActiveRunContext, AnalysisRunOrchestrationService, AnalysisRunContext, AnalysisRunEvent, assertUnhandledRunEvent } from '../../core/services/analysis-run-orchestration.service';
import { DocumentVersionService, DocumentVersionDto } from '../../core/services/document-version.service';
import { LineEditParserService } from '../../core/services/line-edit-parser.service';
import { SuggestionAnchorService, TextEdit } from '../../core/services/suggestion-anchor.service';
import { SuggestionKeyService } from '../../core/services/suggestion-key.service';
import { ApplyCorrectionEvent } from '../language-engine/issue-panel.component';
import { proofreadDiff, isWhitespaceOnlySuggestion } from '../../core/utils/proofread-diff';
import { normalizeTextForAnalysis } from '../../core/utils/normalize-text-for-analysis';
import { SuggestionCardComponent } from './suggestion-card.component';
import { AnalysisRunTabComponent } from './analysis-run-tab.component';
import { KtivModeLockReason } from '../../shared/ktiv-mode-toggle/ktiv-mode-toggle.component';
import { AnalysisHistoryTabComponent } from './analysis-history-tab.component';
import { AnalysisVersionsTabComponent } from './analysis-versions-tab.component';
import { JobProgressInlineComponent } from '../../shared/job-progress-inline/job-progress-inline.component';
import { AppOverlayService } from '../../core/services/app-overlay.service';
import { ShowPointerStringKey, showPointerString } from '../../core/i18n/show-pointer-strings';
import { ownValue } from '../../core/utils/own-value';

@Component({
  selector: 'app-analysis-panel',
  standalone: true,
  imports: [CommonModule, FormsModule, SuggestionCardComponent, AnalysisRunTabComponent, AnalysisHistoryTabComponent, AnalysisVersionsTabComponent, JobProgressInlineComponent],
  templateUrl: './analysis-panel.component.html',
  styleUrl: './analysis-panel.component.scss'
})
export class AnalysisPanelComponent implements OnChanges, OnInit, OnDestroy {
  @Input() bookId: string | null = null;
  @Input() chapterId: string | null = null;
  @Input() sceneId: string | null = null;
  /** Book language (e.g. 'he', 'en'). Used for analysis. Defaults to 'he' if not set. */
  @Input() bookLanguage: string | null = null;
  /** Current document plain text (from editor). Used for Proofread diff and Line Edit offset mapping. */
  @Input() documentText: string = '';
  /** Chapter/scene the current document belongs to; used to avoid restoring with stale documentText after chapter switch. */
  @Input() documentChapterId: string | null = null;
  @Input() documentSceneId: string | null = null;
  /** If provided, called before run/streaming so the editor can save; must return Promise that resolves when save is done. */
  @Input() saveBeforeRun?: () => Promise<void>;
  @Output() analysisStarted = new EventEmitter<void>();
  /**
   * The run's event stream, fanned out to the host to drive the run-progress dialog, which needs it before
   * a job id exists. Every event the panel handles is forwarded EXCEPT `'streaming-token'` (high-volume, no
   * host consumer), `'progress'` included, but its percent is not for hosts: progress has exactly one owner
   * (JobRegistryService), so no host may derive a second percent from it.
   *
   * It is NOT a byte-for-byte copy of the orchestration stream: a `'sync-result'` / `'job-result'` whose
   * origin no longer matches the context on screen becomes `{ kind: 'result-dropped' }`
   * ({@link resultBelongsToRunOrigin}), and the run's TERMINAL arrives as the synthetic `'run-finished'`
   * ({@link emitRunFinished}). Those two members are emitted by this panel and by nothing else.
   */
  @Output() runEvent = new EventEmitter<AnalysisRunEvent>();
  @Output() applyCorrection = new EventEmitter<ApplyCorrectionEvent>();
  @Output() showInDocument = new EventEmitter<{ suggestionId?: string; startOffset?: number; endOffset?: number; originalText?: string }>();
  @Output() suggestionRangesChange = new EventEmitter<{ suggestionId?: string; startOffset: number; endOffset: number }[]>();
  /** Emits a scroll target so the editor stays on this word after the next highlight update (e.g. after dismiss/accept). */
  @Output() scrollTargetChange = new EventEmitter<{ startOffset: number; endOffset: number; originalText?: string }>();
  @Output() revertToVersion = new EventEmitter<string>();

  /**
   * A Linguistic result asked to be taken to the book-wide writing-style build, which lives on the book
   * dashboard. Pure pass-through from the run tab to the editor, which owns
   * both the assistant's mode switch and the dashboard. This panel deliberately does not handle it itself:
   * the destination is not inside this panel's tab set.
   */
  @Output() openStyleBaselineHome = new EventEmitter<void>();

  /**
   * The FULL analysis-type vocabulary, bound to the history tab's filter chips: results of a type that is
   * no longer startable (Custom) stay viewable AND filterable, so the chips keep the full list.
   */
  readonly analysisTypes = ANALYSIS_TYPES;

  /** The passes the run-tab picker offers. Custom is deliberately absent; see the constant's doc. */
  readonly startableAnalysisTypes = STARTABLE_ANALYSIS_TYPES;

  /**
   * Panel chrome language: book-scoped, Hebrew default, English only for an English book.
   *
   * Delegated to `runChromeLang`, the one implementation of that rule. The panel renders the
   * sentences the orchestration service composes in the run's language, so the two must not be able to
   * disagree about what a non-en, non-he book gets.
   */
  get panelLang(): 'he' | 'en' {
    return runChromeLang(this.bookLanguage);
  }

  /** Logical direction for the panel chrome; follows the book language so en books render ltr. */
  get panelDir(): 'rtl' | 'ltr' {
    return this.panelLang === 'en' ? 'ltr' : 'rtl';
  }

  /**
   * Localized panel chrome strings (he default, en when the book is English). Keeps he/en parity.
   *
   * NOTE for anyone adding or removing a key: `key` is a plain `string`, NOT a closed union like the
   * sibling `RunDialogLabelKey` / `DashboardLabelKey`, and the two maps are independent
   * `Record<string, string>` literals with `?? key` as the miss fallback. So nothing - not the compiler,
   * not a parity spec - catches a key added to one language and forgotten in the other, or a key left
   * behind after its only caller is deleted. Both maps must be edited together, by hand.
   */
  panelLabel(key: string): string {
    const he: Record<string, string> = {
      title: 'ניתוח',
      run: 'הרץ ניתוח',
      running: 'מריץ...',
      highlight: 'הדגש מילים מוצעות במסמך',
      tabRun: 'ריצה',
      tabHistory: 'היסטוריה',
      tabVersions: 'גרסאות',
      // DRAFT he - needs native review
      asyncBannerMsg: 'ניתוח רץ ברקע - עקוב אחר ההתקדמות בעמוד הפעילות',
      asyncBannerDismiss: 'סגור',
    };
    const en: Record<string, string> = {
      title: 'Analysis',
      run: 'Run analysis',
      running: 'Running...',
      highlight: 'Highlight suggestion words in document',
      tabRun: 'Run',
      tabHistory: 'History',
      tabVersions: 'Versions',
      asyncBannerMsg: 'Analysis running in the background - track progress in the Activity Center',
      asyncBannerDismiss: 'Dismiss',
    };
    const map = this.panelLang === 'he' ? he : en;
    return map[key] ?? key;
  }

  /** Localized label for an analysis-type picker button (he default, en fallback). */
  analysisTypeLabel(value: string): string {
    return ownValue(ANALYSIS_TYPE_LABELS[this.panelLang], value) ?? value;
  }

  /**
   * Localized string for the Show pointer.
   *
   * Follows the panel's own chrome language, i.e. the BOOK language, like every other string on this
   * surface. The assistant it opens is app-level Hebrew-default; see `show-pointer-strings.ts`.
   */
  showPointerLabel(key: ShowPointerStringKey): string {
    return showPointerString(this.panelLang, key);
  }

  /**
   * Open Show, on the dock's assistant tab, from the pointer's button. The same call the dock's own
   * launcher makes. The dock is a drawer beside the page, so the editor and this panel stay mounted
   * and nothing about the open chapter is disturbed.
   */
  openShow(): void {
    this.overlays.openTab('assistant');
  }

  selectedAnalysisType: string = 'Proofread';
  isRunning = false;
  streamingText = '';
  /**
   * True while an async (long) chapter job is in flight.
   * Set on `job-started`; cleared when the run finishes (success, error, or cancel).
   * Drives the compact in-panel progress banner so the user can dismiss it without losing
   * the editor. The Activity Center is the canonical progress home for the duration.
   */
  asyncJobInFlight = false;
  /**
   * The registry job id the in-panel progress bar follows: set by {@link adoptAsyncBannerForJob} (on
   * `'job-started'` or a remount over a running job), handed to a still-running job of the same unit by
   * {@link deriveRunState}, cleared at the next run start. `app-job-progress-inline` reads the percent
   * straight off {@link JobRegistryService.jobById$}, the owner the run dialog and the Activity Center read
   * too, so the three surfaces cannot drift.
   *
   * Never captured from a `sync-result`'s embedded `result.jobId`: that id is never tracked in the client
   * registry, so `jobById$` would render nothing for it.
   */
  currentRunJobId: string | null = null;
  /**
   * Persistent companion to the transient {@link asyncJobInFlight}. True once the CURRENT in-flight run
   * has gone async (a `job-started` fired) and its banner has NOT been dismissed; cleared at run start,
   * on dismiss, and on every run terminal. Unlike `asyncJobInFlight` (which `ngOnChanges` zeroes on a
   * context switch so the banner does not linger on the wrong chapter), this survives navigation, so
   * `ngOnChanges` can RECONSTRUCT the banner (`asyncJobInFlight = asyncBannerActiveForRun &&
   * isRunningForCurrentContext`) when the user returns to the still-running origin context.
   */
  private asyncBannerActiveForRun = false;

  history: AnalysisResultDto[] = [];
  /** All analyses from the API (Active + Archived); History tab shows only Archived. Exposed for child component bindings. */
  allAnalyses: AnalysisResultDto[] = [];
  historyFilterType: string | null = null;

  /** When true, emit suggestion ranges so the editor highlights them; when false, emit [] so no highlights are applied. */
  highlightSuggestionsInDocument = true;
  /** Sub-tab: 'run' shows only latest result; 'history' shows filter + list + selected; 'versions' shows saved snapshots. */
  activeSubTab: 'run' | 'history' | 'versions' = 'run';
  /** Error message from last run (e.g. "Proofread text is too long"); cleared on next run or success. */
  runError: string | null = null;
  /** The analysis type {@link runError} is about; null = shown under every type. */
  private runErrorType: string | null = null;
  /** {@link runError} is the server's refusal of a proofread whose tier is not set up. See {@link settleRefusal}. */
  private runErrorIsRefusal = false;

  /** {@link runError} while the type it belongs to is the selected one; it waits, unshown, under another type. */
  get shownRunError(): string | null {
    return this.runErrorType === null || this.runErrorType === this.selectedAnalysisType ? this.runError : null;
  }

  private setRunError(message: string | null, analysisType: string | null = null, isRefusal = false): void {
    this.runError = message;
    this.runErrorType = analysisType;
    this.runErrorIsRefusal = isRefusal;
  }
  /** Latest result shown on Run tab (set when run completes or streaming completes). */
  latestResult: AnalysisResultDto | null = null;
  /** Proofread suggestions populated from server-side AnalysisSuggestion rows; shown on Run tab with Accept/Dismiss. */
  proofreadSuggestions: AnalysisSuggestion[] = [];
  /** Keys of dismissed Line Edit suggestions (so we hide them in History). Key: `${resultId}-${original}-${suggested}` */
  dismissedLineEditKeys = new Set<string>();
  /** Keys of accepted Line Edit suggestions in History (read-only display). */
  acceptedLineEditKeys = new Set<string>();
  /** Keys of dismissed Proofread suggestions in History view. Key: `${resultId}-${original}-${suggested}` */
  dismissedProofreadHistoryKeys = new Set<string>();
  /** Keys of accepted Proofread suggestions in History (read-only display). */
  acceptedProofreadHistoryKeys = new Set<string>();
  /** Active run subscription; cancelled on destroy or when starting a new run. */
  private runSubscription: Subscription | null = null;
  /**
   * The ONE in-flight history read. `loadHistory` has many issuers for the SAME (chapter, scene) key (the
   * run terminal, the sub-tab switch, the analysis-type switch, the filter fallback, a Redo's refresh, its
   * own retry timer), and a context-change check passes both of two same-key reads, so a slower OLDER
   * answer could overwrite `allAnalyses` with a snapshot from before the just-finished run's row. One slot,
   * unsubscribed before each new read, means only the LAST ISSUED read writes. See {@link loadHistory} for
   * why cancelling cannot strand `proofreadFinalizing`.
   */
  private historySub: Subscription | null = null;
  /**
   * The ONE in-flight versions read, held for the same reason as {@link historySub}; see
   * {@link loadVersions}.
   */
  private versionsSub: Subscription | null = null;
  /** Original document text at the time of each Proofread run (key = chapterId-sceneId-createdAt). Used so History diff shows all suggestions including accepted. */
  proofreadOriginalDocumentByRunKey = new Map<string, string>();
  /** True after we've restored proofread suggestions for the current chapter/scene (so we don't re-run diff on every documentText change while user edits). */
  private hasRestoredProofreadForCurrentContext = false;
  /**
   * One-shot: a freshly-completed streaming Proofread asks to auto-open its first suggestion once the
   * authoritative (reliability-checked) server row is surfaced via restoreProofreadStateFromLatestResult.
   * Streaming completion itself cannot auto-show: the synthetic result lacks proofreadResultUnreliable,
   * so surfacing is deferred to the loadHistory adopt path instead.
   */
  private autoShowFirstProofreadAfterRestore = false;
  /**
   * True between a streaming Proofread completing and loadHistory adopting the authoritative server row.
   * During this window the synthetic row carries neither suggestions nor the reliability flag, so the Run
   * tab must show a "finalizing" hint instead of a premature "No changes needed" (the run may still surface
   * edits or an unreliable warning). Cleared the moment loadHistory resolves for THIS context (success or
   * error), once the run's own persisted row is available (or retries to fetch it are exhausted).
   */
  proofreadFinalizing = false;
  /**
   * Remaining loadHistory retries while finalizing a streaming Proofread whose persisted row (carrying the
   * reliability flag) has not replicated into the history response yet. Surfacing the client diff before
   * that row arrives would expose an unreliable run's bogus deletion flood, so we wait/retry instead.
   */
  private proofreadFinalizeRetriesLeft = 0;
  /**
   * True while history is being re-read after a run whose answer was lost, so the server may hold a newer
   * result than {@link latestResult}. Until a read answers, the emptied Run tab must not read as "no changes
   * needed". Whichever read answers first resolves it, and a list it left empty gets the earlier cards back.
   */
  runOutcomePending = false;
  private proofreadFinalizeRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly proofreadFinalizeMaxRetries = 3;
  private readonly proofreadFinalizeRetryMs = 600;
  /** Versions list for the Versions tab (chapter/scene document snapshots). */
  versions: DocumentVersionDto[] = [];
  /** Timestamp when the current run started (for duration display). */
  private runStartedAt: number | null = null;
  /**
   * Chapter/scene the CURRENT run was started against (captured in prepareForRun). Runs are non-blocking
   * and the panel instance is reused across navigation, so an async terminal can arrive after the user
   * switched chapters. resultBelongsToRunOrigin compares this origin against the live
   * this.chapterId/this.sceneId (mirroring the loadHistory guard); a result whose origin no longer matches
   * is DROPPED, so a prior chapter's result never injects into - or is accepted into - the new chapter's
   * document, and the host is told `result-dropped` instead of a success.
   */
  private runOriginChapterId: string | null = null;
  private runOriginSceneId: string | null = null;
  // The run's OWN book and type, read by `recordRunErrorForOrigin` rather than whatever is selected when
  // the terminal lands. The four runOrigin* fields are one key, captured together in `prepareForRun`: the
  // held-failure claim must key on exactly what `AnalysisRunOrchestrationService.matchesUnheardTerminal`
  // keys on (book, chapter, scene, type). A dimension added there and not here makes this hold coarser.
  private runOriginBookId: string | null = null;
  private runOriginAnalysisType: string | null = null;
  /**
   * Persisted analysis-result ids known BEFORE the current run started (captured in prepareForRun).
   * A streaming run's persisted row is the one whose id is NOT in this set, which is how we tell the
   * just-completed run apart from a pre-existing analysis when deciding whether to swap a synthetic
   * streaming result for its persisted row (see loadHistory).
   */
  private analysisResultIdsBeforeRun = new Set<string>();
  /**
   * How long the run that produced the result on screen took (e.g. "45s", "2m 10s"). null when this panel did
   * not see that run succeed: a run that failed leaves an earlier result on screen, whose time this is not.
   */
  lastRunDurationLabel: string | null = null;
  /** Line Edit suggestions for the current Run tab (from server-side AnalysisSuggestion rows). */
  lineEditRunSuggestions: AnalysisSuggestion[] = [];
  /** True after we've restored Line Edit suggestions for the current chapter/scene (so we don't re-run mapping on every documentText change while user edits). */
  private hasRestoredLineEditForCurrentContext = false;
  /** Consistency suggestions (register/tense/POV) for the current Run tab; navigate-only AnalysisSuggestion rows on the linguistic result. */
  consistencyRunSuggestions: AnalysisSuggestion[] = [];
  /** True after we've restored consistency suggestions for the current chapter/scene. */
  private hasRestoredConsistencyForCurrentContext = false;
  /** Keys of dismissed consistency suggestions (so we hide them in History). Reuses the line-edit key shape. */
  dismissedConsistencyKeys = new Set<string>();
  /** Cached list of Active analyses (by status) for the current chapter/scene, used for re-analysis warnings. */
  private activeAnalyses: AnalysisResultDto[] = [];
  /** True when documentText has changed since the last relocation pass; cleared after relocateAll runs. */
  private offsetsDirty = false;
  /**
   * Suggestions this panel accepted, dismissed or set aside, minus those reverted since, each with the attempt that
   * settled it last. Their cards stay off the Run tab whatever a history read says: its answer can predate the
   * write of the outcome. Only {@link settle} adds to it.
   */
  private readonly settledSuggestions = new Map<string, object>();
  /** Snapshot of documentText at the time analysis results were loaded or last relocated; used to detect edits. */
  private lastAnalysisDocumentText = '';
  /**
   * The accepted correction whose text has not reached {@link documentText} yet; null = none. The editor applies
   * a correction in a later task, so until then the open suggestions' ranges describe the text before it: no
   * range is emitted, and a second accept is ignored because the editor would build it on the uncorrected
   * document and lose the first. Ends on the editor's answer, `applied` or `notApplied` (it always gives one), or
   * on a context change. A change of text alone does not end it: that can be the author's typing.
   */
  private correctionAwaitingText: object | null = null;
  /** IDs of suggestions currently being explained via the Why? button (empty = none loading). */
  explainingSuggestionIds = new Set<string>();
  /** IDs of suggestions whose originalText can no longer be found in the document (stale after user edit). */
  staleSuggestionIds = new Set<string>();
  /** Server chunk thresholds for analysis-jobs vs sync; set from API so client matches server. */
  chunkThresholds: { proofreadChunkTargetWords: number; lineEditChunkTargetWords: number } | null = null;

  /**
   * Latest writing-style status read for the current book/language (null while loading / no book).
   *
   * Read-only here (the build lives on the book dashboard): the Linguistic result must still be able to
   * say that the baseline its deviations were measured against is missing or out of date.
   */
  styleBaselineStatus: BookStyleBaselineStatusDto | null = null;
  /**
   * The latest in-flight GET status fetch. Held so a newer loadStyleBaselineStatus() call cancels the
   * previous one: without this, two overlapping fetches for the SAME (book, language) can resolve out of
   * order and a slower OLDER response would overwrite the newer snapshot. The book/language guard only
   * drops responses after a context SWITCH, not same-key overlaps.
   */
  private styleBaselineStatusSub: Subscription | null = null;
  /**
   * Map backend AnalysisSuggestionDto to the unified AnalysisSuggestion shape used in the UI.
   * Offset relocation is handled separately by SuggestionAnchorService in emitSuggestionRanges / onShowInDocument.
   *
   * Deliberately NO length heuristic (such as dropping a long original with a tiny suggestion): the
   * server's SuggestionDiffService is the single source of truth for suggestion validity, and on a whole
   * range that shape is a real large deletion (removing a duplicated sentence), so a client copy of the
   * guard silently discards verified corrections. Fix a malformed suggestion at the source.
   */
  private mapDtoSuggestions(
    result: AnalysisResultDto | null | undefined
  ): AnalysisSuggestion[] {
    // Whitespace-only rows stay pending on the server but are invisible here, so no count, navigation or highlight sees them.
    // Consistency cards are flag-only (original may equal suggested), so they are exempt.
    const list: AnalysisSuggestionDto[] = (result?.suggestions ?? [])
      .filter(dto => isConsistencySuggestion(dto) || !isWhitespaceOnlySuggestion(dto.originalText, dto.suggestedText))
      .sort((a, b) => a.orderIndex - b.orderIndex);
    const mapped: AnalysisSuggestion[] = list.map(dto => ({
      id: dto.id,
      startOffset: dto.startOffset,
      endOffset: dto.endOffset,
      original: dto.originalText,
      suggested: dto.suggestedText,
      reason: dto.reason ?? undefined,
      category: dto.category ?? undefined,
      ruleId: dto.ruleId ?? undefined,
      explanation: dto.explanation ?? undefined,
      outcome: dto.outcome ?? undefined,
      contextBefore: dto.contextBefore ?? undefined,
      contextAfter: dto.contextAfter ?? undefined
    }));

    return mapped;
  }

  /**
   * A Proofread result's cards. A result that carries a `suggestions` array is the server's list and is
   * shown exactly as sent, an empty one included: the server withholds suggestions by rule (the shape and
   * mark guards, the book's spelling mode) while `resultText` still holds the model's raw edits, so a
   * client diff of it would show them again. Only a result with NO list (the synthetic row a streaming
   * run builds client-side) falls back to diffing `resultText` against the document. null = nothing to
   * derive (no list and no document or result text).
   */
  private proofreadSuggestionsOf(result: AnalysisResultDto): AnalysisSuggestion[] | null {
    if (Array.isArray(result.suggestions)) return this.mapDtoSuggestions(result);
    if (this.documentText && result.resultText) return proofreadDiff(this.documentText, result.resultText);
    return null;
  }

  // Run state that OUTLIVES this instance. Every tab or mode switch destroys this panel while the run it
  // started keeps going, so the members below read that run from the two owners that DO survive an
  // unmount - `JobRegistryService` for an async job, `AnalysisRunOrchestrationService` for the run it
  // owns - rather than from this instance's own fields, which are blank on a fresh mount.

  /** Live subscription to the two run-state owners; torn down with this instance. */
  private runStateSub: Subscription | null = null;
  /** True once {@link watchRunState} has subscribed, so its FIRST (synchronous) emission - which lands
   *  inside the host's change-detection pass, from `ngOnInit` - does not re-enter change detection. */
  private runStateWatchStarted = false;
  /** True while the registry holds a non-terminal job matching this panel's exact context. */
  private registryRunningForContext = false;
  /** The orchestration service's owned run, when it matches this panel's exact context. */
  private ownedRunForContext: ActiveRunContext | null = null;
  /** Registry job ids seen RUNNING for this context, so their terminal can be recognized here. */
  private readonly observedRunningJobIds = new Set<string>();
  /**
   * Run terminals this instance has already reacted to, keyed by job id for an async run and by
   * `run:<runId>` for a sync one.
   *
   * Two things dedupe against it. (1) The instance that STARTED the run marks its own terminal here when
   * it applies the result inline, so the terminal watcher does not then refetch the same history a second
   * time. (2) The two watcher halves - "a matched registry job went terminal" and "the owned run ended" -
   * both fire for one async run, whichever order they land in, and only the first does the work.
   */
  private readonly handledRunTerminals = new Set<string>();

  /**
   * Registry job ids whose in-panel banner THIS instance has already settled - by raising it (either
   * from the run's own `'job-started'` or from {@link adoptAsyncBannerForJob}) or by the author
   * dismissing it. See that method for why a one-shot ledger rather than a plain restore.
   */
  private readonly bannerSettledJobIds = new Set<string>();

  /**
   * Registry job ids this instance saw end with `endedBy: 'poll-error'`, i.e. the CLIENT ran out of
   * poll reads, not the server. `JobRegistryService.track` RESUMES such
   * a job (status back to running, `endedBy` cleared), so its 'failed' is provisional. Recorded here
   * because the resumed job no longer carries `endedBy`: this set is how the running branch of
   * {@link deriveRunState} tells a resume apart from any other running emission, and it is the ONLY
   * thing allowed to release a job's two one-shot ledgers ({@link handledRunTerminals},
   * {@link bannerSettledJobIds}). A server terminal never enters it, so it stays handled once.
   */
  private readonly pollLostJobIds = new Set<string>();

  /**
   * Registry job ids whose banner the author DISMISSED on this instance (every job the
   * banner covered at that moment: the one it mirrored plus any other watched job for the unit, since
   * the banner is the unit's). A resume after a poll loss re-raises the banner only for a job not in
   * here, so the documented contract holds: a dismiss is sticky for the life of this instance.
   */
  private readonly bannerDismissedJobIds = new Set<string>();

  ngOnInit(): void {
    this.loadChunkThresholds();
    this.watchRunState();
    this.ktivLandedSub = this.hebrewStyle.landed$.subscribe((bookId) => {
      if (bookId === this.bookId) this.onKtivModeChanged();
    });
  }

  /** A spelling-mode write landed; listened to on the service so a save whose control unmounted still counts. */
  private ktivLandedSub: Subscription | null = null;

  /**
   * The (book, chapter, scene, type) unit this panel is currently SHOWING. The same tuple
   * {@link resultBelongsToRunOrigin} compares, so "a run is in flight here" and "this result belongs
   * here" cannot answer differently about the same run.
   */
  private get currentJobContext(): AnalysisJobContext {
    return {
      bookId: this.bookId,
      chapterId: this.chapterId,
      sceneId: this.sceneId ?? null,
      analysisType: this.selectedAnalysisType,
    };
  }

  /**
   * Subscribe to the two owners of run state that survive this panel's unmount.
   *
   * `combineLatest` rather than two subscriptions because the two halves have to be read TOGETHER: an
   * async run is described by both (the registry holds its progress, the service holds the run), and the
   * dedupe below is what stops one run's terminal being handled twice.
   */
  private watchRunState(): void {
    this.runStateSub = combineLatest([
      this.jobRegistry.jobs$,
      this.orchestrationService.activeRun$,
    ]).subscribe(([jobs, activeRun]) => {
      this.lastJobsSnapshot = jobs;
      this.lastOwnedRunSnapshot = activeRun;
      this.deriveRunState();
    });
    this.runStateWatchStarted = true;
  }

  /** The most recent emission of each owner, so {@link deriveRunState} can be re-run without one. */
  private lastJobsSnapshot: TrackedJob[] = [];

  /**
   * The spelling mode is locked while the registry holds a non-terminal whole-book proofread of this book.
   * The registry knows a run this client started or found on a book load (`reattach`); a run another tab
   * started later, or one whose poll this client lost, reads as not live here.
   */
  get ktivLockReason(): KtivModeLockReason | null {
    const bookId = this.bookId;
    const live = !!bookId && this.lastJobsSnapshot.some(j =>
      j.kind === 'book-proofread' && j.bookId === bookId && !isTerminal(j.status));
    return live ? 'whole-book-proofread' : null;
  }
  private lastOwnedRunSnapshot: ActiveRunContext | null = null;

  /**
   * Re-derive run state after THIS PANEL's context changed rather than the owners'.
   *
   * `combineLatest` only fires when one of the two owners emits, and a chapter/scene/type switch is
   * neither: without this the derived flags would keep describing the unit the user just left, and the
   * analyze button on the NEW unit would stay disabled behind a run that is not its own. The
   * per-context observation state is dropped first so the recompute cannot read the switch itself as a
   * run terminal.
   */
  private refreshRunStateForContext(): void {
    this.observedRunningJobIds.clear();
    this.ownedRunForContext = null;
    // `notify: false` - every caller is already inside a change-detection pass (`ngOnChanges`) or a DOM
    // event handler that will be followed by one, so a `detectChanges()` here would only re-enter.
    this.deriveRunState(false);
  }

  /**
   * Fold the latest (jobs, owned run) snapshot into this panel's derived run state, and notice any
   * terminal that belongs to the context on screen.
   *
   * The terminal half is needed because a job that finishes while this panel is unmounted leaves no trace
   * in any field of the instance that eventually mounts, so the ONLY way that instance can show the result
   * is to notice the transition itself and re-read history.
   */
  private deriveRunState(notify = true): void {
    const jobs = this.lastJobsSnapshot;
    const activeRun = this.lastOwnedRunSnapshot;
    const ctx = this.currentJobContext;
    const matching = jobs.filter(j => jobMatchesAnalysisContext(j, ctx));
    this.registryRunningForContext = matching.some(j => !isTerminal(j.status));

    for (const job of matching) {
      if (!isTerminal(job.status)) {
        // A job this instance saw LOST (poll-error) is running again, so the registry
        // resumed it. Its lost 'failed' claimed both one-shot ledgers below, which would make this resumed
        // run invisible: no banner, and its REAL terminal returning early from noteRunTerminal (no history
        // refetch, the finished result never shown until a context change). Treat it as a fresh watch:
        // release the terminal claim, and the banner claim unless the author dismissed that banner here.
        if (this.pollLostJobIds.delete(job.id)) {
          this.handledRunTerminals.delete(job.id);
          if (!this.bannerDismissedJobIds.has(job.id)) this.bannerSettledJobIds.delete(job.id);
        }
        this.observedRunningJobIds.add(job.id);
        this.adoptAsyncBannerForJob(job.id);
        continue;
      }
      // Remember a CLIENT-side loss before the watched-running gate, so a loss this
      // instance first sees as already terminal (it was on another unit when the poll ran out) still
      // lets a later resume through. Only `'poll-error'`: a server terminal is forever (the registry
      // never resumes it), so it keeps the handled-once rule.
      if (job.endedBy === 'poll-error') this.pollLostJobIds.add(job.id);
      // Only a job this panel actually watched RUNNING counts as "just finished here". A registry entry
      // that was already terminal when this instance mounted is history, not an event.
      if (!this.observedRunningJobIds.delete(job.id)) continue;
      // A banner ADOPTED for a job this instance did not start (a remount, a reattach, or a whole-book
      // proofread's child) has no run event to clear it; only this terminal does. The banner is the UNIT's,
      // not one job's: if another watched job for this unit is still running, the banner hands over to it
      // (`bannerSettledJobIds` already holds that job, so it could never re-adopt). The flags are left as
      // they are (a dismissed banner stays dismissed); only the last job clears them.
      if (this.currentRunJobId === job.id) {
        const stillRunning = matching.find(j => j.id !== job.id && !isTerminal(j.status));
        if (stillRunning) {
          this.currentRunJobId = stillRunning.id;
        } else {
          this.asyncJobInFlight = false;
          this.asyncBannerActiveForRun = false;
        }
      }
      this.noteRunTerminal(job.id);
    }

    const previous = this.ownedRunForContext;
    this.ownedRunForContext = activeRun && this.ownedRunMatches(activeRun, ctx) ? activeRun : null;
    if (previous && !this.ownedRunForContext) {
      // The owned run ended (or moved off this context). Key it by its job id when it had one, so the
      // registry half above and this half are the same key for the same run.
      this.noteRunTerminal(previous.jobId ?? `run:${previous.runId}`);
    }

    this.consumeUnheardRunTerminal(ctx);

    if (notify && this.runStateWatchStarted) this.cdr.detectChanges();
  }

  /**
   * Give this instance the in-page indicator for an async run it did not necessarily start.
   *
   * `asyncJobInFlight`, `asyncBannerActiveForRun` and `currentRunJobId` are per-instance and blank on every
   * mount (an Edit-help tab or Review/Edit switch destroys the panel), so without this a panel remounted
   * over a live job shows no banner and no job id for `app-job-progress-inline`. The id is read from the
   * registry, never polled here, so the in-panel bar, the run dialog and the Activity Center read one owner.
   *
   * Settled ONCE per job id per instance ({@link bannerSettledJobIds}), so a registry progress tick cannot
   * put back a banner {@link dismissAsyncBanner} dismissed; ids are per dispatch, so the next run's banner
   * is not suppressed. A job the registry RESUMES after a client poll loss is released once
   * ({@link pollLostJobIds}) unless its banner was dismissed here. A dismiss lasts only for this instance:
   * a tab switch and back re-adopts a still-running job and the banner returns; making it outlive the
   * mount means moving it to state the panel does not own (the registry or the orchestration service).
   */
  private adoptAsyncBannerForJob(jobId: string): void {
    if (this.bannerSettledJobIds.has(jobId)) return;
    this.bannerSettledJobIds.add(jobId);
    // The one id the in-panel progress bar mirrors.
    this.currentRunJobId = jobId;
    // Persist that this run is an async job with an active banner, so a later navigation away from and
    // back to this unit reconstructs it (see the ngOnChanges reconcile).
    this.asyncBannerActiveForRun = true;
    this.asyncJobInFlight = true;
  }

  /**
   * Show a run terminal that reached NO surface when it fired.
   *
   * A run outlives this panel, which is destroyed on every Edit-help tab or Review/Edit switch. A run that
   * fails while unmounted, or that the service cancelled because the author started one on another
   * chapter, has no history row for `noteRunTerminal -> loadHistory(true)` to find, so without this the
   * author sees the PREVIOUS result and no banner. Read HERE because this is the one place that runs both
   * when a fresh instance mounts (`watchRunState`'s first emission) and when the context changes to the
   * terminal's unit (`refreshRunStateForContext`). The claim is single-shot and unit-scoped, so it is not
   * re-shown and does not follow the reader. It cannot collide with a live run: the service clears a
   * unit's pending notice when a run starts on it, and never records one a subscriber already heard.
   */
  private consumeUnheardRunTerminal(ctx: AnalysisJobContext): void {
    // THIS INSTANCE'S OWN HELD FAILURE FIRST. The service's slot only holds terminals NOBODY heard; one
    // this panel heard while showing a DIFFERENT unit is held by {@link recordRunErrorForOrigin}. Same
    // claim rule as the service's (unit-scoped, single-shot, read here on both a mount and a context
    // change), keyed on the same four dimensions as `AnalysisRunOrchestrationService.matchesUnheardTerminal`.
    const held = this.heldRunErrorForOrigin;
    if (held
      && held.bookId === (ctx.bookId ?? null)
      && held.chapterId === (ctx.chapterId ?? null)
      && held.sceneId === (ctx.sceneId ?? null)
      && held.analysisType === ctx.analysisType) {
      this.heldRunErrorForOrigin = null;
      this.setRunError(held.message, held.analysisType, held.isRefusal);
      return;
    }
    const terminal = this.orchestrationService.takeUnheardRunTerminal({
      bookId: ctx.bookId ?? '',
      chapterId: ctx.chapterId ?? '',
      sceneId: ctx.sceneId ?? null,
      analysisType: ctx.analysisType,
    });
    if (!terminal) return;
    // The message only. Nothing here claims the run is still running or has produced anything, so the
    // spinner flags are left exactly as this instance found them - a fresh mount has them down already,
    // and a live run for this unit is impossible (see above).
    this.setRunError(terminal.message, terminal.analysisType, terminal.proofreadRefused);
    // No surface heard this refusal, so no surface has re-read the tier for it either.
    if (terminal.proofreadRefused) this.rereadTierAfterRefusal();
  }

  /**
   * A failure banner for a run whose ORIGIN is not the unit on screen, held until it is.
   *
   * This panel keeps its `runSubscription` across a chapter switch (a run outlives the surface), so a
   * terminal can be HEARD BY A SURFACE THAT HAS MOVED ON. The service then holds nothing (a subscriber
   * existed), and writing `runError` directly would show a chapter A failure under chapter B, to be wiped
   * by the next context change. So {@link recordRunErrorForOrigin} banners it now when the origin's chapter
   * and scene are on screen (book and type are not compared on that path), and otherwise holds it here for
   * {@link consumeUnheardRunTerminal}, which claims it once, only on a match of book, chapter, scene and
   * type, as the service slot does, so the two cannot both show one failure. Per-instance, because this
   * state exists only while the instance that heard the terminal is alive. A null `runOriginChapterId` (no origin ever captured, e.g. a terminal driven
   * straight into {@link handleRunEvent}) counts as on origin.
   */
  private heldRunErrorForOrigin: {
    bookId: string | null;
    chapterId: string | null;
    sceneId: string | null;
    analysisType: string | null;
    message: string;
    isRefusal: boolean;
  } | null = null;

  /**
   * `resultMayExist` is the event's own flag: the server is asked what is current before anything goes back.
   * `isRefusal` re-reads the tier, which belongs to the book, so another chapter of it on screen needs it too.
   */
  private recordRunErrorForOrigin(message: string, resultMayExist = false, isRefusal = false): void {
    if (isRefusal && (this.runOriginBookId ?? this.bookId) === this.bookId) this.rereadTierAfterRefusal();
    const originKnown = this.runOriginChapterId !== null;
    const onOrigin = !originKnown
      || (this.runOriginChapterId === this.chapterId && this.runOriginSceneId === (this.sceneId ?? null));
    if (onOrigin) {
      this.heldRunErrorForOrigin = null;
      this.setRunError(message, this.runOriginAnalysisType, isRefusal);
      this.runOutcomePending = resultMayExist;
      if (resultMayExist) this.loadHistory(true);
      else this.restoreRunTabAfterFailedRun();
      return;
    }
    // The WHOLE key, not just the unit: a failure held with only (chapter, scene) would be claimed by the
    // next context matching those two, whatever run it belongs to, bannering a Proofread failure over a
    // Line Edit just started there. The banner text names the type, so that is not cosmetic. Book is in
    // the key because this panel can outlive a book switch.
    this.heldRunErrorForOrigin = {
      bookId: this.runOriginBookId,
      chapterId: this.runOriginChapterId,
      sceneId: this.runOriginSceneId,
      analysisType: this.runOriginAnalysisType,
      message,
      isRefusal,
    };
  }

  /**
   * Starting a run empties the Run tab's lists. A run that failed leaves the earlier result in force, so its
   * open suggestions go back; without this the tab reads the emptied list as "no changes needed". A list that
   * already holds cards is left alone: a history read filled it, and the author may be working on them.
   */
  private restoreRunTabAfterFailedRun(): void {
    const result = this.latestResult;
    if (!result || !this.documentMatchesCurrentContext || !this.documentText) return;
    const type = result.analysisType || result.type;
    if (type === 'Proofread' && !this.proofreadSuggestions.length) this.restoreProofreadStateFromLatestResult();
    else if (type === 'LineEdit' && !this.lineEditRunSuggestions.length) this.restoreLineEditStateFromResult(result);
    else if (type === 'LinguisticAnalysis' && !this.consistencyRunSuggestions.length) this.restoreConsistencyStateFromResult(result);
  }

  /** Does the service's owned run belong to the unit on screen? */
  private ownedRunMatches(run: ActiveRunContext, ctx: AnalysisJobContext): boolean {
    return run.bookId === ctx.bookId
      && run.chapterId === ctx.chapterId
      && run.sceneId === (ctx.sceneId ?? null)
      && run.analysisType === ctx.analysisType;
  }

  /**
   * A run for the context on screen reached its terminal. Refetch history so the finished result is
   * surfaced, unless this instance already applied it inline.
   *
   * Deduped per instance (see {@link handledRunTerminals}), so one panel refreshes ONCE per run however
   * many of the two owners report the same terminal.
   */
  private noteRunTerminal(key: string): void {
    if (this.handledRunTerminals.has(key)) return;
    if (!this.bookId || !this.chapterId) return;
    // Claim the key only once the refetch below is actually going to run: the set records work DONE, so
    // adding it ahead of the id guard would permanently mark a terminal "handled" for a run whose ids
    // were momentarily null, and this instance would never refetch for that run again.
    this.handledRunTerminals.add(key);
    // Merge rather than replace: an in-session Accepted/Dismissed set on the OTHER analysis types this
    // context holds is not invalidated by one run finishing.
    this.loadHistory(true);
  }

  /**
   * Mark the run this instance is executing as already handled, so the terminal watcher does not repeat
   * the history refetch this panel has just done through the run's own result event.
   */
  private markOwnRunTerminalHandled(): void {
    const key = this.currentRunJobId ?? this.startedRunKey;
    if (key) this.handledRunTerminals.add(key);
  }

  /**
   * The key of the run this instance STARTED, captured at start time. Held because the service clears
   * its owned-run publication the instant the run ends, and the panel's own terminal handler can run
   * after that - at which point there is nothing left to derive the key from.
   */
  private startedRunKey: string | null = null;

  /**
   * Fetch the server chunk thresholds for the CURRENT book language and cache them for the async-vs-sync
   * decision. The server sizes chunks per language (a dense script like Hebrew/Arabic chunks at a lower word
   * count than the Latin ceiling), so this must send this.language and re-run on a language change; otherwise
   * the client would pick sync /analyze while the server chunks. On error the orchestration falls back to its
   * built-in defaults.
   */
  private loadChunkThresholds(): void {
    this.analysisService.getChunkThresholds(this.language).subscribe({
      next: (t) => { this.chunkThresholds = t; this.cdr.detectChanges(); },
      error: () => { /* use defaults in orchestration */ }
    });
  }

  ngOnDestroy(): void {
    // This panel is mounted under `@if (editHelpView === 'analysis')` inside `@else if (reviewMode ===
    // 'edit')`, so an Edit-help sub-tab or Review/Edit switch DESTROYS it; the host's run dialog lives
    // outside that `@if` and reads `run-finished` as `canceled`. A run started through `startRun` is owned
    // by the orchestration service and survives the unmount, so emitting here would put a "Canceled" card
    // over a live run. The emit is kept only for a run this panel owns and the service does not: the
    // streaming path (`runStreaming` subscribes `doRunStreaming` directly, so the unsubscribe below ends
    // it). A new panel-owned run lands in this branch by default, the safe direction.
    // An @Output emitted from ngOnDestroy DOES reach the host: Angular's destroyViewTree cleans child views
    // first and cleanUpView runs executeOnDestroys BEFORE processCleanups, so the parent's output
    // subscription is still live here (proven by the real-template DOM specs).
    if (this.isRunning && !this.serviceOwnsCurrentRun()) {
      this.isRunning = false;
      this.emitRunFinished();
    }
    // An editor answer that comes after this must not re-anchor cards, or store an outcome for them.
    this.correctionAwaitingText = null;
    this.runSubscription?.unsubscribe();
    // NO service-wide poll teardown here: the poll belongs to the RUN and the run to the service, so
    // stopping it from a dying view would make an unmount cancel a live analysis.
    this.runStateSub?.unsubscribe();
    this.refusalRereadSub?.unsubscribe();
    this.ktivLandedSub?.unsubscribe();
    this.clearProofreadFinalizeRetryTimer();
    // The history read writes ONLY this instance's fields, so an answer arriving after the view is
    // gone can reach nothing. Unlike the run (which the service owns and which must survive an unmount),
    // there is nothing to keep alive here. The latch goes with it: `proofreadFinalizing` is per-instance
    // and a remount starts it down.
    this.historySub?.unsubscribe();
    this.versionsSub?.unsubscribe();
    this.styleBaselineStatusSub?.unsubscribe();
  }

  /**
   * Is the run this panel is currently showing OWNED by the orchestration service - i.e. will it survive
   * this panel being destroyed?
   *
   * True for every run started through {@link runAnalysis}. False for a streaming run (which this panel
   * still subscribes directly) and false once the service's run has ended.
   */
  private serviceOwnsCurrentRun(): boolean {
    const owned = this.orchestrationService.activeRun;
    return !!owned && !!this.startedRunKey && `run:${owned.runId}` === this.startedRunKey;
  }

  /** Effective book language for the status read (defaults to 'he'). */
  private get baselineLanguage(): string {
    return (this.bookLanguage?.trim()) || 'he';
  }

  /** Fetch the current style-baseline status for this book/language and update the run tab. */
  loadStyleBaselineStatus(): void {
    if (!this.bookId) {
      this.styleBaselineStatus = null;
      return;
    }
    const bookId = this.bookId;
    const lang = this.baselineLanguage;
    // Cancel any earlier in-flight status fetch so a slower OLDER response cannot overwrite this newer
    // snapshot (or trigger a stale reattach). The book/language guard below only drops responses after a
    // context SWITCH; it does not cover overlapping fetches for the SAME (book, language).
    this.styleBaselineStatusSub?.unsubscribe();
    this.styleBaselineStatusSub = this.styleBaselineService.getStyleBaselineStatus(bookId, lang).subscribe({
      next: (status) => {
        // Ignore a stale response after the user switched books OR languages (baseline is per (book, language)).
        if (this.bookId !== bookId || this.baselineLanguage !== lang) return;
        this.styleBaselineStatus = status;
        // No reattach here: a build started anywhere is reattached by the dashboard's row, the one surface
        // that can also show its progress and terminate it. This surface only reads.
        this.cdr.detectChanges();
      },
      error: () => {
        // Leave whatever we had; the row simply hides when status is null/unknown.
      },
    });
  }

  /**
   * The run tab's tier toggle committed a tier change. For LinguisticAnalysis that changes the ACTIVE
   * MODEL, which the style-baseline status's `builtWithDifferentModel` is computed against, so the
   * status is stale once the write lands. Routed through
   * `loadStyleBaselineStatus()`, which cancels the in-flight status GET and re-checks (book, language) on
   * the answer: a raw fetch of its own would race it and let an older answer win.
   */
  onTierChanged(): void {
    this.loadStyleBaselineStatus();
  }

  /**
   * A spelling-mode write for this book landed, from any control. Each result's `ktivModeStale` is computed by
   * the server at read time against the mode then in force, so the shown results are re-read; the merging read
   * keeps this session's card state.
   */
  onKtivModeChanged(): void {
    this.loadHistory(true);
  }

  /**
   * Drop the current (book, language)'s writing-style snapshot and cancel any status GET still in flight
   * for it, so a late answer for a superseded context cannot repaint the pointer on the new one.
   */
  private resetStyleBaselineStatus(): void {
    this.styleBaselineStatusSub?.unsubscribe();
    this.styleBaselineStatus = null;
  }

  // The style-baseline build, its poll and its reattach live on `BookStyleBaselineStatusRowComponent`
  // (book dashboard); this panel only reads the status. Do NOT add a build entry point here: a book-wide
  // build reachable from a per-chapter panel is mis-scoped.


  /** Cancel any pending "wait for the run's persisted row" retry and reset its budget. */
  private clearProofreadFinalizeRetryTimer(): void {
    if (this.proofreadFinalizeRetryTimer != null) {
      clearTimeout(this.proofreadFinalizeRetryTimer);
      this.proofreadFinalizeRetryTimer = null;
    }
  }

  constructor(
    private analysisService: AnalysisService,
    private documentVersionService: DocumentVersionService,
    private cdr: ChangeDetectorRef,
    private orchestrationService: AnalysisRunOrchestrationService,
    private lineEditParser: LineEditParserService,
    private suggestionKeyService: SuggestionKeyService,
    private suggestionAnchorService: SuggestionAnchorService,
    private styleBaselineService: StyleBaselineService,
    private jobRegistry: JobRegistryService,
    private hebrewStyle: HebrewStyleService,
    private aiTier: AiTierService,
    /**
     * The Show pointer's button opens the dock through this. `providedIn: 'root'` with no dependencies
     * of its own, so specs need no provider for it (a non-root dependency would NullInjector).
     */
    private overlays: AppOverlayService
  ) {}


  get canRun(): boolean {
    if (!this.bookId || !this.chapterId) return false;
    return !this.proofreadUnavailable;
  }

  /** The last tier answer the Run tab's toggle showed for this book and language; null = not known. */
  tierAnswer: BookAiTierDto | null = null;

  /** The one tier read a refused proofread asks for; its answer reaches the Run button on every sub-tab. */
  private refusalRereadSub: Subscription | null = null;

  /**
   * The toggle's answer. While a refusal's own re-read is open the refusal waits for that one: an answer to an
   * older read may describe the server as it was before it refused.
   */
  onTierRead(answer: BookAiTierDto | null): void {
    this.tierAnswer = answer;
    if (!this.refusalRereadSub || this.refusalRereadSub.closed) this.settleRefusal(answer);
  }

  /** One read per refusal, superseding an open one. It starts no run, and a failed read changes nothing. */
  private rereadTierAfterRefusal(): void {
    if (!this.bookId) return;
    this.refusalRereadSub?.unsubscribe();
    this.refusalRereadSub = this.aiTier.reread(this.bookId).subscribe((answer) => {
      this.tierAnswer = answer;
      this.settleRefusal(answer);
      this.cdr.detectChanges();
    });
  }

  /**
   * Keep the refusal and the tier answer from saying two things, or one thing twice. Still not set up: the tier
   * line (or the note under Run) states the reason, so the refusal goes. Able to run now: the refusal is no longer
   * true, and what is left to say is that the run did not start.
   */
  private settleRefusal(answer: BookAiTierDto | null): void {
    const after = refusalAfter(answer);
    if (after === null) return;
    const message = after === 'over' ? proofreadString(this.panelLang, 'startFailed') : null;
    if (this.runErrorIsRefusal) this.setRunError(message, this.runErrorType);
    const held = this.heldRunErrorForOrigin;
    if (held?.isRefusal && held.bookId === this.bookId) {
      this.heldRunErrorForOrigin = message === null ? null : { ...held, message, isRefusal: false };
    }
  }

  /**
   * The server said the selected task cannot run here because its fixed tier is not set up. Only a definite
   * answer blocks Run: with no answer (loading, a failed read) the button stays and the server decides.
   */
  get proofreadUnavailable(): boolean {
    return fixedTierState(tierRowFor(this.tierAnswer, this.selectedAnalysisType)) === 'unavailable';
  }

  get proofreadUnavailableNote(): string {
    return proofreadUnavailableText(this.panelLang);
  }

  /**
   * Is a run in flight for the unit this panel is CURRENTLY showing?
   *
   * The Run button and the run guards read this, not `isRunning`: the panel instance is REUSED across
   * navigation (so `isRunning` would block a chapter with no run) and destroyed on every tab or mode
   * switch (so instance fields alone would render the button ENABLED mid-run). Scene-precise, mirroring
   * {@link resultBelongsToRunOrigin}. Three disjuncts:
   *  1. {@link registryRunningForContext}: a tracked, non-terminal async job for this exact (book,
   *     chapter, scene, type); the registry keeps polling after the panel that started it is gone.
   *  2. {@link ownedRunForContext}: the run `AnalysisRunOrchestrationService` owns, the only description
   *     a SYNC run has (no `'job-started'` fires for it, so it never reaches the client registry).
   *  3. this instance's own live run: true from the click rather than the next stream emission, so the
   *     button cannot flicker enabled. It has no type term, so it is the STRICTER one (a type switch
   *     mid-run keeps the button disabled), the safe direction for a disjunction to be wrong in.
   */
  get isRunningForCurrentContext(): boolean {
    if (this.registryRunningForContext) return true;
    if (this.ownedRunForContext) return true;
    return this.isRunning
      && this.runOriginChapterId === this.chapterId
      && this.runOriginSceneId === (this.sceneId ?? null);
  }

  onSelectAnalysisType(type: string): void {
    this.selectedAnalysisType = type;
    // The analysis TYPE is part of the unit a run belongs to, so re-derive the run state for it -
    // otherwise switching from a type with a run in flight to one without would leave the analyze button
    // disabled (and switching the other way would leave it enabled over a live run).
    this.refreshRunStateForContext();
    // The cached arrays below can be arbitrarily old for the type just selected (this panel is rebuilt on
    // every tab switch while runs keep finishing behind it). Show the cache INSTANTLY and reconcile in the
    // background; `loadHistory` re-checks (chapter, scene) on its answer, so a later switch discards it.
    this.reconcileHistoryInBackground();

    if (!this.allAnalyses || this.allAnalyses.length === 0) {
      this.activeSubTab = 'run';
      return;
    }

    const activeForType = this.activeAnalyses.filter(
      r => (r.analysisType || r.type) === type
    );
    const allForType = this.allAnalyses.filter(
      r => (r.analysisType || r.type) === type
    );
    const candidates = (activeForType.length ? activeForType : allForType)
      .slice()
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    const candidate = candidates[0];

    if (!candidate) {
      this.activeSubTab = 'run';
      return;
    }

    if (!this.isSameRun(this.latestResult, candidate)) this.lastRunDurationLabel = null;
    this.latestResult = candidate;

    if (this.documentMatchesCurrentContext && this.documentText) {
      if (type === 'Proofread') {
        this.restoreProofreadStateFromLatestResult();
      } else if (type === 'LineEdit') {
        this.restoreLineEditStateFromResult(candidate);
      } else if (type === 'LinguisticAnalysis') {
        this.restoreConsistencyStateFromResult(candidate);
      }
    }

    this.activeSubTab = 'run';
  }

  /**
   * Switch the panel's sub-tab: the ONE call site for all three. Versions reloads; History reconciles in
   * the background behind the cached list, because a run that finished while the panel was unmounted is
   * missing from what `allAnalyses` held at the last load.
   */
  selectSubTab(tab: 'run' | 'history' | 'versions'): void {
    this.activeSubTab = tab;
    if (tab === 'versions') {
      this.loadVersions();
      return;
    }
    if (tab === 'history') this.reconcileHistoryInBackground();
  }

  /**
   * Re-read this context's analyses without blanking what is on screen.
   *
   * `loadHistory(true)` MERGES: it replaces `allAnalyses` from the server answer but keeps this session's
   * Accepted/Dismissed key sets, so a background reconcile cannot silently un-dismiss a suggestion the
   * user has just dealt with. Two guards are `loadHistory`'s own: the response is dropped unless
   * (chapter, scene) still match, so a switch made while it is in flight cannot repaint; and the read
   * supersedes whatever read is still in flight, so this reconcile - which shares its key with every
   * other issuer - cannot be overwritten by an older answer for the same chapter.
   */
  private reconcileHistoryInBackground(): void {
    if (!this.bookId || !this.chapterId) return;
    this.loadHistory(true);
  }

  setHistoryFilter(type: string | null): void {
    this.historyFilterType = type;
    // When we already have a full history snapshot, just rebuild client-side
    // from allAnalyses to avoid an extra network round-trip on every filter click.
    if (this.allAnalyses && this.allAnalyses.length) {
      this.rebuildHistoryFromAllAnalyses();
      // Preserve any in-flight streaming run (no id) in the History list,
      // but only when its analysis type matches the current history filter (or when showing All).
      if (this.latestResult && !this.latestResult.id) {
        const latestType = this.latestResult.analysisType || this.latestResult.type;
        if (!this.historyFilterType || latestType === this.historyFilterType) {
          this.history = [this.latestResult, ...this.history];
        }
      }
    } else {
      this.loadHistory();
    }
  }

  /** Call after Revert (or other outcome change) so History tab shows updated suggestion statuses (e.g. Reverted). */
  refreshHistory(): void {
    this.loadHistory();
  }

  /** Reload versions list and outcomes so Versions tab updates (e.g. Revert → Redo button, or after Redo). */
  refreshVersions(): void {
    this.loadVersions();
  }

  /**
   * Read this context's document versions, with the same supersession and stale guard as
   * {@link loadHistory}.
   *
   * `versions` is not display-only: `onRevert` emits the clicked id to the host, which reverts the
   * document, so a stale list is a Revert button pointed at another chapter's snapshot. It has several
   * issuers (`ngOnChanges`, `selectSubTab`, `refreshVersions`, the Redo and Revert-outcome paths), so two
   * answers can race. This read raises no flag and writes only `versions`, so a cancel strands nothing.
   */
  loadVersions(): void {
    if (!this.bookId || !this.chapterId) return;
    const loadingChapterId = this.chapterId;
    const loadingSceneId = this.sceneId ?? undefined;
    const isStale = () =>
      this.chapterId !== loadingChapterId || (this.sceneId ?? undefined) !== loadingSceneId;
    // Cancel the read this one replaces BEFORE issuing, so two answers for the same key can never race.
    this.versionsSub?.unsubscribe();
    this.versionsSub = this.documentVersionService.list(this.bookId, this.chapterId, this.sceneId ?? undefined).subscribe({
      next: (list) => {
        // The stale check runs FIRST, before anything is written: a late answer from a prior
        // navigation reaches nothing.
        if (isStale()) return;
        const raw = list ?? [];
        // Sort newest → oldest so we keep the latest snapshot per suggestion when de-duping.
        raw.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

        const seenSuggestionIds = new Set<string>();
        const seenSuggestionKeys = new Set<string>();
        const deduped: DocumentVersionDto[] = [];

        for (const v of raw) {
          const sid = (v.suggestionId ?? '').toLowerCase();
          if (sid) {
            if (seenSuggestionIds.has(sid)) {
              continue;
            }
            seenSuggestionIds.add(sid);
            deduped.push(v);
            continue;
          }

          if (v.originalText != null && v.suggestedText != null) {
            const key = `${normalizeTextForAnalysis(v.originalText)}\u241f${normalizeTextForAnalysis(v.suggestedText)}`;
            if (seenSuggestionKeys.has(key)) {
              continue;
            }
            seenSuggestionKeys.add(key);
            deduped.push(v);
          } else {
            deduped.push(v);
          }
        }

        this.versions = deduped;
        this.cdr.detectChanges();
      },
      error: () => {
        // Stale check first here too, for the same reason: a late failure must not blank the list of the
        // chapter the reader has moved to.
        if (isStale()) return;
        this.versions = [];
        this.cdr.detectChanges();
      }
    });
  }

  onRevert(versionId: string): void {
    this.revertToVersion.emit(versionId);
  }


  /** Re-apply the suggestion (replace original with suggested), set outcome to Accepted, refresh versions and history. */
  onRedoVersion(v: DocumentVersionDto): void {
    const analysisId = v.analysisResultId ?? v.analysisId;
    if (!analysisId || v.originalText == null || v.suggestedText == null || !this.bookId || !this.chapterId) return;

    let dto: AnalysisSuggestionDto | null = null;
    const suggestionId = (v.suggestionId ?? '').toLowerCase();
    if (suggestionId) {
      dto = this.findSuggestionDtoById(suggestionId);
    }

    if (!dto) {
      const aidLower = analysisId.toLowerCase();
      const orig = normalizeTextForAnalysis(v.originalText);
      const sugg = normalizeTextForAnalysis(v.suggestedText);
      const analysis = this.allAnalyses.find(r => (r.id || '').toLowerCase() === aidLower);
      dto = analysis?.suggestions?.find(s =>
        normalizeTextForAnalysis(s.originalText ?? '') === orig &&
        normalizeTextForAnalysis(s.suggestedText ?? '') === sugg
      ) ?? null;
    }

    if (!dto?.id) {
      // Legacy analyses without persisted suggestions: still re-apply in the editor and refresh
      // History/Versions so the UI no longer shows this version as "reverted".
      this.applyCorrection.emit({
        text: v.suggestedText,
        originalText: v.originalText,
        analysisId,
        skipCreatingVersion: true
      });
      this.refreshHistory();
      this.refreshVersions();
      return;
    }

    // Re-apply the suggestion in the editor without creating another version. It counts as accepted once the
    // editor says that the document holds it.
    const { bookId, chapterId } = this;
    const id = dto.id;
    const key = this.proofreadSuggestionKeyForDto(dto);
    const release = this.settle(id);
    let answered = false;
    this.applyCorrection.emit({
      text: v.suggestedText,
      originalText: v.originalText,
      analysisId,
      skipCreatingVersion: true,
      applied: () => {
        if (answered) return;
        answered = true;
        if (key) this.suggestionKeyService.trackRecentOutcomeKey(key);
        this.storeOutcome(id, 'Accepted', bookId, chapterId, stored => {
          if (stored) {
            // Refresh lists so Versions/History reflect new outcome and styling.
            this.loadHistory(true);
            this.loadVersions();
          } else {
            // Even if PATCH fails, refresh so UI reflects whatever the server currently has.
            this.refreshHistory();
            this.refreshVersions();
          }
        });
      },
      notApplied: release
    });
  }

  markSuggestionReverted(analysisId: string, originalText: string, suggestedText: string, suggestionId?: string | null): void {
    const { updatedSuggestionIds, recentKeys } = suggestionId
      ? this.suggestionKeyService.markSuggestionRevertedById(this.latestResult, this.allAnalyses, suggestionId)
      : this.suggestionKeyService.markSuggestionReverted(this.latestResult, this.allAnalyses, analysisId, originalText, suggestedText);

    // Open again: nothing that hid the card when it was accepted may keep it off the Run tab.
    updatedSuggestionIds.forEach(id => this.settledSuggestions.delete(id));
    const withoutReverted = (keys: Set<string>) => new Set([...keys].filter(k => !recentKeys.includes(k)));
    this.acceptedProofreadHistoryKeys = withoutReverted(this.acceptedProofreadHistoryKeys);
    this.acceptedLineEditKeys = withoutReverted(this.acceptedLineEditKeys);

    this.persistRevertedOutcomes(updatedSuggestionIds);
  }

  private persistRevertedOutcomes(updatedSuggestionIds: Set<string>): void {
    if (!this.bookId || !this.chapterId || updatedSuggestionIds.size === 0) {
      this.refreshHistory();
      this.refreshVersions();
      return;
    }

    const calls = Array.from(updatedSuggestionIds).map(id =>
      this.analysisService.updateSuggestionOutcome(this.bookId!, this.chapterId!, id, 'Reverted')
    );

    forkJoin(calls).subscribe({
      next: () => {
        this.refreshHistory();
        this.refreshVersions();
      },
      error: () => {
        this.refreshHistory();
        this.refreshVersions();
      }
    });
  }


  getLineEdit(current: AnalysisResultDto) {
    return this.lineEditParser.getLineEdit(current);
  }


  private recomputeLineEditOffsets(): void {
    // The same whitespace-only predicate the restore applies, so a row that changes nothing a reader
    // can see cannot ride an offset recompute back onto the Run tab, whatever list reached this field.
    const visible = this.lineEditRunSuggestions.filter(s => !isWhitespaceOnlySuggestion(s.original, s.suggested));
    const result = this.lineEditParser.recomputeLineEditOffsets(visible, this.documentText);
    if (result.changed || visible.length !== this.lineEditRunSuggestions.length) {
      this.lineEditRunSuggestions = [...result.suggestions];
      this.emitSuggestionRanges();
    }
  }

  onLineEditAccept(suggestion: AnalysisSuggestion, current: AnalysisResultDto): void {
    if (this.correctionAwaitingText || suggestion.stale || (suggestion.id && this.staleSuggestionIds.has(suggestion.id))) return;
    const key = this.suggestionKeyService.lineEditSuggestionKey(current, {
      original: suggestion.original,
      suggested: suggestion.suggested
    });
    this.acceptCard(suggestion, current, key, 'lineEditRunSuggestions', 'acceptedLineEditKeys');
    this.emitSuggestionRanges();
  }

  /**
   * Take an accepted card off its list and hand it to the editor. It counts as accepted only when the editor says
   * that the document holds the correction, also if the panel has moved on by then. A correction the editor
   * skipped puts the card back, to be judged against the text like any other, unless it was dismissed meanwhile.
   * `s` can be the History tab's copy of the card, and a history read can replace the cards while the editor works.
   */
  private acceptCard(
    s: AnalysisSuggestion,
    result: AnalysisResultDto | null,
    key: string | null,
    list: 'proofreadSuggestions' | 'lineEditRunSuggestions',
    acceptedKeys: 'acceptedProofreadHistoryKeys' | 'acceptedLineEditKeys'
  ): void {
    const { bookId, chapterId } = this;
    const shown = this[list];
    const isSame = (a: AnalysisSuggestion) => (b: AnalysisSuggestion) =>
      a.id ? a.id === b.id : a.original === b.original && a.suggested === b.suggested;
    const card = shown.includes(s) ? s : shown.find(isSame(s));
    this[list] = shown.filter(x => x !== card);
    const release = s.id ? this.settle(s.id) : null;
    this.emitCorrection(s, result?.id ?? undefined, {
      applied: () => {
        if (key) {
          this[acceptedKeys] = new Set([...this[acceptedKeys], key]);
          this.suggestionKeyService.trackRecentOutcomeKey(key);
        }
        if (bookId && chapterId && result?.id && s.id) this.storeOutcome(s.id, 'Accepted', bookId, chapterId);
      },
      skipped: () => {
        const isOpenAgain = release?.() ?? true;
        if (card && isOpenAgain) {
          const left = this[list];
          const next = shown.slice(shown.indexOf(card) + 1).find(x => left.some(isSame(x)));
          const place = next ? left.findIndex(isSame(next)) : left.length;
          this[list] = [...left.slice(0, place), card, ...left.slice(place)];
        }
        this.offsetsDirty = true;
        this.reanchorShownSuggestions();
      }
    });
  }

  /**
   * Hand an accepted card to the editor and wait for the corrected text. The card must already be off its list:
   * the editor can answer inside the emit. `applied` runs at the first answer, also when the panel shows another
   * chapter by then; `skipped` only while the panel still waits for this correction.
   */
  private emitCorrection(
    s: AnalysisSuggestion, analysisId: string | undefined, on: { applied: () => void; skipped: () => void }
  ): void {
    // Typing since the last pass: every range, this card's included, is put on the text the edit applies to. The
    // History tab's copy of a card never follows the text, so the card is placed also without typing.
    if (this.offsetsDirty) this.reanchorShownSuggestions();
    if (this.documentText) {
      const { relocatedStart, relocatedEnd, stale } = this.suggestionAnchorService.relocateOne(s, this.documentText);
      if (!stale) [s.startOffset, s.endOffset] = [relocatedStart, relocatedEnd];
    }
    const edit: TextEdit | null = s.startOffset != null && s.endOffset != null
      ? { start: s.startOffset, end: s.endOffset, replacement: normalizeTextForAnalysis(s.suggested) }
      : null;
    const correction = {};
    let answered = false;
    this.correctionAwaitingText = correction;
    this.applyCorrection.emit({
      text: s.suggested,
      ...(s.startOffset != null && s.endOffset != null ? { startOffset: s.startOffset, endOffset: s.endOffset } : {}),
      originalText: s.original,
      analysisId,
      suggestionId: s.id,
      applied: text => {
        if (!answered) on.applied();
        answered = true;
        if (this.correctionAwaitingText === correction) this.adoptCorrectedText(text, edit);
      },
      notApplied: () => {
        answered = true;
        if (this.correctionAwaitingText !== correction) return;
        this.correctionAwaitingText = null;
        on.skipped();
        this.emitSuggestionRanges();
      }
    });
  }

  /**
   * The corrected text arrived: move the open suggestions onto it, then show their ranges again. `text` is taken as
   * {@link documentText} at once; the host binds the same text in the change detection that follows.
   */
  private adoptCorrectedText(text: string, edit: TextEdit | null): void {
    this.correctionAwaitingText = null;
    const before = this.lastAnalysisDocumentText || this.documentText;
    this.documentText = text;
    for (const list of [this.proofreadSuggestions, this.lineEditRunSuggestions]) {
      this.suggestionAnchorService.carryAcrossEdit(list, before, text, edit);
    }
    this.offsetsDirty = true;
    // Not left to the emit: with highlights switched off it returns before re-anchoring. The text is known here
    // also when it is empty, and then no open suggestion has its words any more.
    this.reanchorShownSuggestions(true);
    this.emitSuggestionRanges();
  }

  onLineEditDismiss(suggestion: AnalysisSuggestion, current: AnalysisResultDto): void {
    const key = this.suggestionKeyService.lineEditSuggestionKey(current, {
      original: suggestion.original,
      suggested: suggestion.suggested
    });
    this.dismissedLineEditKeys = new Set([...this.dismissedLineEditKeys, key]);
    this.suggestionKeyService.trackRecentOutcomeKey(key);
    // Remove from the current Run tab suggestions so dismissed items disappear immediately
    this.lineEditRunSuggestions = this.lineEditRunSuggestions.filter(x => x !== suggestion);
    if (this.bookId && this.chapterId && current.id && suggestion.id) {
      this.storeOutcome(suggestion.id, 'Dismissed', this.bookId, this.chapterId);
    }
    if (suggestion.startOffset != null && suggestion.endOffset != null) {
      this.scrollTargetChange.emit({ startOffset: suggestion.startOffset, endOffset: suggestion.endOffset, originalText: suggestion.original || undefined });
    }
    this.emitSuggestionRanges();
  }

  /** Dismiss a navigate-only consistency suggestion (it has no Accept); persists the outcome like line-edit. */
  onConsistencyDismiss(suggestion: AnalysisSuggestion, current: AnalysisResultDto): void {
    const key = this.suggestionKeyService.lineEditSuggestionKey(current, {
      original: suggestion.original,
      suggested: suggestion.suggested
    });
    this.dismissedConsistencyKeys = new Set([...this.dismissedConsistencyKeys, key]);
    this.suggestionKeyService.trackRecentOutcomeKey(key);
    // Remove from the current Run tab list so the dismissed item disappears immediately.
    this.consistencyRunSuggestions = this.consistencyRunSuggestions.filter(x => x !== suggestion);
    if (this.bookId && this.chapterId && current.id && suggestion.id) {
      this.storeOutcome(suggestion.id, 'Dismissed', this.bookId, this.chapterId);
    }
    if (suggestion.startOffset != null && suggestion.endOffset != null) {
      this.scrollTargetChange.emit({ startOffset: suggestion.startOffset, endOffset: suggestion.endOffset, originalText: suggestion.original || undefined });
    }
    this.emitSuggestionRanges();
  }

  onShowInDocument(s: AnalysisSuggestion): void {
    if (this.documentText && s.original) {
      const relocated = this.suggestionAnchorService.relocateOne(s, this.documentText);
      s.startOffset = relocated.relocatedStart;
      s.endOffset = relocated.relocatedEnd;
      s.stale = relocated.stale;
      if (s.id) {
        if (relocated.stale) {
          this.staleSuggestionIds = new Set([...this.staleSuggestionIds, s.id]);
        } else {
          const updated = new Set(this.staleSuggestionIds);
          updated.delete(s.id);
          this.staleSuggestionIds = updated;
        }
      }
    }
    if (s.startOffset != null && s.endOffset != null && !s.stale) {
      this.showInDocument.emit({
        suggestionId: s.id,
        startOffset: s.startOffset,
        endOffset: s.endOffset,
        originalText: s.original || undefined
      });
    } else if (s.original) {
      this.showInDocument.emit({
        suggestionId: s.id,
        originalText: s.original
      });
    }
  }

  /** Auto-select the first suggestion's range in the editor so the user immediately sees what changed. */
  private autoShowFirstSuggestion(): void {
    if (!this.proofreadSuggestions.length) return;
    const first = this.proofreadSuggestions[0];
    if (first.startOffset != null && first.endOffset != null) {
      this.showInDocument.emit({
        suggestionId: first.id,
        startOffset: first.startOffset,
        endOffset: first.endOffset,
        originalText: first.original || undefined
      });
    }
  }

  onProofreadAccept(s: AnalysisSuggestion): void {
    if (this.correctionAwaitingText || s.stale || (s.id && this.staleSuggestionIds.has(s.id))) return;
    const result = this.latestResult;
    const key = result ? this.suggestionKeyService.proofreadSuggestionKey(result, s) : null;
    this.acceptCard(s, result, key, 'proofreadSuggestions', 'acceptedProofreadHistoryKeys');
    this.emitSuggestionRanges();
    this.cdr.detectChanges();
  }

  onProofreadDismiss(s: AnalysisSuggestion): void {
    this.proofreadSuggestions = this.proofreadSuggestions.filter(x => x !== s);
    if (this.latestResult) {
      const key = this.suggestionKeyService.proofreadSuggestionKey(this.latestResult, s);
      this.dismissedProofreadHistoryKeys = new Set([...this.dismissedProofreadHistoryKeys, key]);
      this.suggestionKeyService.trackRecentOutcomeKey(key);
      if (this.bookId && this.chapterId && this.latestResult.id && s.id) {
        this.storeOutcome(s.id, 'Dismissed', this.bookId, this.chapterId);
      }
    }
    if (s.startOffset != null && s.endOffset != null) {
      this.scrollTargetChange.emit({ startOffset: s.startOffset, endOffset: s.endOffset, originalText: s.original || undefined });
    }
    this.emitSuggestionRanges();
    this.cdr.detectChanges();
  }

  private applyExplanationToSuggestionDtos(suggestionId: string, explanation: string): void {
    const apply = (result: AnalysisResultDto | null | undefined) => {
      const dto = result?.suggestions?.find(x => x.id === suggestionId);
      if (dto) dto.explanation = explanation;
    };
    apply(this.latestResult);
    this.allAnalyses?.forEach(r => { if (r !== this.latestResult) apply(r); });
  }

  /**
   * Keep a suggestion's card off the Run tab. The answer lets it back and returns true, unless a later attempt
   * settled it again.
   */
  private settle(suggestionId: string): () => boolean {
    const attempt = {};
    this.settledSuggestions.set(suggestionId, attempt);
    return () => {
      return this.settledSuggestions.get(suggestionId) === attempt && this.settledSuggestions.delete(suggestionId);
    };
  }

  /**
   * Give a suggestion its outcome here and on the server. When the write fails the server still holds it open, so a
   * full read may show its card again; not after an accept, because the document already holds that correction.
   */
  private storeOutcome(
    suggestionId: string, outcome: SuggestionOutcome, bookId: string | null, chapterId: string | null,
    done?: (stored: boolean) => void
  ): void {
    const release = this.settle(suggestionId);
    this.suggestionKeyService.applyOutcomeToSuggestionDtos(
      this.latestResult, this.allAnalyses, suggestionId, outcome
    );
    if (!bookId || !chapterId) return;
    this.analysisService.updateSuggestionOutcome(bookId, chapterId, suggestionId, outcome).subscribe({
      next: () => done?.(true),
      error: () => {
        if (outcome !== 'Accepted') release();
        done?.(false);
      }
    });
  }

  private findSuggestionDtoById(suggestionId: string): AnalysisSuggestionDto | null {
    return this.suggestionKeyService.findSuggestionDtoById(
      this.latestResult, this.allAnalyses, suggestionId
    );
  }

  private proofreadSuggestionKeyForDto(dto: AnalysisSuggestionDto): string | null {
    return this.suggestionKeyService.proofreadSuggestionKeyForDto(this.allAnalyses, dto);
  }

  onExplainSuggestion(s: AnalysisSuggestion): void {
    if (!s.id || !this.bookId || !this.chapterId) return;
    if (this.explainingSuggestionIds.has(s.id)) return;
    this.explainingSuggestionIds.add(s.id);
    this.cdr.detectChanges();
    this.analysisService.explainSuggestion(this.bookId, this.chapterId, s.id).subscribe({
      next: (res) => {
        s.explanation = res.explanation;
        this.applyExplanationToSuggestionDtos(s.id!, res.explanation);
        this.explainingSuggestionIds.delete(s.id!);
        this.cdr.detectChanges();
      },
      error: () => {
        this.explainingSuggestionIds.delete(s.id!);
        this.cdr.detectChanges();
      }
    });
  }

  onProofreadHistoryAccept(event: { suggestion: AnalysisSuggestion; result: AnalysisResultDto }): void {
    if (this.correctionAwaitingText) return;
    const { suggestion: s, result: current } = event;
    const key = this.suggestionKeyService.proofreadSuggestionKey(current, s);
    this.acceptCard(s, current, key, 'proofreadSuggestions', 'acceptedProofreadHistoryKeys');
    this.emitSuggestionRanges();
  }

  onProofreadHistoryDismiss(event: { suggestion: AnalysisSuggestion; result: AnalysisResultDto }): void {
    const { suggestion: s, result: current } = event;
    const key = this.suggestionKeyService.proofreadSuggestionKey(current, s);
    this.dismissedProofreadHistoryKeys = new Set([...this.dismissedProofreadHistoryKeys, key]);
    this.suggestionKeyService.trackRecentOutcomeKey(key);
    if (this.bookId && this.chapterId && current.id && s.id) {
      this.storeOutcome(s.id, 'Dismissed', this.bookId, this.chapterId);
    }
  }

  /**
   * Emit current suggestion ranges so the editor can show highlights.
   * For Proofread, uses proofreadSuggestions; for Line Edit, uses lineEditRunSuggestions.
   * Emits [] when highlightSuggestionsInDocument is false, and while an accepted correction's text is awaited.
   */
  private emitSuggestionRanges(): void {
    if (!this.highlightSuggestionsInDocument) {
      this.suggestionRangesChange.emit([]);
      return;
    }
    const ranges = this.reanchorShownSuggestions()
      .filter(s => !s.stale && s.startOffset != null && s.endOffset != null)
      .map(s => ({
        suggestionId: s.id,
        startOffset: s.startOffset!,
        endOffset: s.endOffset!
      }));
    this.suggestionRangesChange.emit(this.correctionAwaitingText ? [] : ranges);
  }

  /**
   * The open suggestions of the result on screen. If the text moved since the last pass, they are first
   * relocated in place, and those whose text is gone are set aside. An empty text normally means that no document
   * is loaded, so it moves nothing unless `textIsKnown`. Nothing moves while a correction is awaited either: its
   * edit is given on the text of the last pass.
   */
  private reanchorShownSuggestions(textIsKnown = !!this.documentText): AnalysisSuggestion[] {
    const type = this.latestResult?.analysisType || this.latestResult?.type;
    let source: AnalysisSuggestion[] = [];
    if (type === 'Proofread') {
      // An unreliable proofread's suggestions are not trustworthy (empty / unrelated / dropped-span -
      // often a flood of bogus deletions). Never surface them as document highlights regardless of what
      // the array currently holds: a streaming run can briefly carry a client-diff before loadHistory
      // adopts the flagged server row, and any later re-emit (document edit, context restore) must also
      // stay clear. emitSuggestionRanges is the single chokepoint for highlights, so gate it here.
      source = this.latestResult?.proofreadResultUnreliable ? [] : this.proofreadSuggestions;
    } else if (type === 'LineEdit') {
      source = this.lineEditRunSuggestions;
    } else if (type === 'LinguisticAnalysis') {
      source = this.consistencyRunSuggestions;
    } else {
      return [];
    }

    if (this.offsetsDirty && textIsKnown && !this.correctionAwaitingText) {
      const relocated = this.suggestionAnchorService.relocateAll(source, this.documentText);
      const newStale = new Set<string>();
      for (let i = 0; i < source.length; i++) {
        // Null-offset consistency fallback items (located nowhere) stay non-navigable and
        // are never treated as stale: there is no anchor to move, only a descriptive cue to preserve.
        if (isConsistencySuggestion(source[i]) && source[i].startOffset == null && source[i].endOffset == null) {
          continue;
        }
        source[i].startOffset = relocated[i].relocatedStart;
        source[i].endOffset = relocated[i].relocatedEnd;
        source[i].stale = relocated[i].stale;
        if (relocated[i].stale && source[i].id) {
          newStale.add(source[i].id!);
        }
      }

      const stalePending = source.filter(s => {
        if (!s.stale || !s.id) return false;
        // Consistency issues are navigate-only awareness items: a moved span is shown stale (dimmed,
        // Show disabled) but NOT auto-dismissed - dropping it would erase a scarce, high-value signal.
        // Only the user dismisses a consistency issue.
        if (isConsistencySuggestion(s)) return false;
        const outcome = (s.outcome || '').toLowerCase();
        return !outcome || outcome === 'pending';
      });
      if (stalePending.length > 0) {
        // Nobody judged these: the text moved from under them. They leave the list exactly as a dismissed one
        // does (hence the dismissed key sets), and the stored outcome says it was not a rejection. A card of
        // this list can have been judged in the History tab, which changes only the result's row, so the row
        // is asked first: its outcome is never overwritten.
        const outdatedIds = new Set<string>();
        for (const s of stalePending) {
          outdatedIds.add(s.id!);
          if (this.findSuggestionDtoById(s.id!)?.outcome) this.settle(s.id!);
          else this.storeOutcome(s.id!, 'Outdated', this.bookId, this.chapterId);
          if (this.latestResult && type === 'Proofread') {
            const key = this.suggestionKeyService.proofreadSuggestionKey(this.latestResult, s);
            this.dismissedProofreadHistoryKeys = new Set([...this.dismissedProofreadHistoryKeys, key]);
            this.suggestionKeyService.trackRecentOutcomeKey(key);
          } else if (this.latestResult && type === 'LineEdit') {
            const key = this.suggestionKeyService.lineEditSuggestionKey(this.latestResult, {
              original: s.original,
              suggested: s.suggested
            });
            this.dismissedLineEditKeys = new Set([...this.dismissedLineEditKeys, key]);
            this.suggestionKeyService.trackRecentOutcomeKey(key);
          }
          newStale.delete(s.id!);
        }
        if (type === 'Proofread') {
          this.proofreadSuggestions = this.proofreadSuggestions.filter(s => !s.id || !outdatedIds.has(s.id));
          source = this.proofreadSuggestions;
        } else if (type === 'LineEdit') {
          this.lineEditRunSuggestions = this.lineEditRunSuggestions.filter(s => !s.id || !outdatedIds.has(s.id));
          source = this.lineEditRunSuggestions;
        }
      }

      this.staleSuggestionIds = newStale;
      this.offsetsDirty = false;
      this.lastAnalysisDocumentText = this.documentText;
    }
    return source;
  }

  /** Called when the user toggles "Highlight suggestion words in document"; re-emit so editor updates. */
  onHighlightOptionChange(): void {
    this.emitSuggestionRanges();
  }


  ngOnChanges(changes: SimpleChanges): void {
    if (changes['bookId'] || changes['bookLanguage']) {
      this.tierAnswer = null;
      this.refusalRereadSub?.unsubscribe();
      // The refusal was about proofreading in the language the book had.
      if (this.runErrorIsRefusal) this.setRunError(null);
    }
    if (changes['bookId'] || changes['chapterId'] || changes['sceneId']) {
      // Clear run state so we don't show another chapter's suggestions; history load will restore if available
      this.latestResult = null;
      this.lastRunDurationLabel = null;
      // Runs are non-blocking and this panel instance is REUSED across navigation, so the async banner is
      // reconciled to the CURRENT context: leaving the running origin hides it, returning to a still-running
      // origin restores it (asyncBannerActiveForRun persists unless the run ended or was dismissed). The
      // job keeps running, tracked by the JobRegistry. The run state is re-derived for the unit moved TO
      // before anything reads `isRunningForCurrentContext`: neither owner emits on an @Input change.
      // `runError` belongs to the unit it was raised on and is cleared BEFORE the re-derive, so a notice
      // `refreshRunStateForContext` claims for the new unit survives.
      this.setRunError(null);
      this.runOutcomePending = false;
      this.refreshRunStateForContext();
      this.asyncJobInFlight = this.asyncBannerActiveForRun && this.isRunningForCurrentContext;
      this.proofreadSuggestions = [];
      this.lineEditRunSuggestions = [];
      this.consistencyRunSuggestions = [];
      this.history = [];
      this.allAnalyses = [];
      this.activeAnalyses = [];
      this.dismissedProofreadHistoryKeys = new Set();
      this.acceptedProofreadHistoryKeys = new Set();
      this.dismissedLineEditKeys = new Set();
      this.acceptedLineEditKeys = new Set();
      this.dismissedConsistencyKeys = new Set();
      this.streamingText = '';
      // Drop streaming-Proofread finalize state from the PREVIOUS context: a stale auto-show one-shot would
      // otherwise open a suggestion from an unrelated run, and a stale finalizing flag / retry timer would
      // bleed into the new chapter/scene.
      this.autoShowFirstProofreadAfterRestore = false;
      this.proofreadFinalizing = false;
      this.proofreadFinalizeRetriesLeft = 0;
      this.clearProofreadFinalizeRetryTimer();
      this.hasRestoredProofreadForCurrentContext = false;
      this.hasRestoredLineEditForCurrentContext = false;
      this.hasRestoredConsistencyForCurrentContext = false;
      this.offsetsDirty = false;
      this.lastAnalysisDocumentText = '';
      this.correctionAwaitingText = null;
      this.settledSuggestions.clear();
      this.explainingSuggestionIds.clear();
      this.staleSuggestionIds = new Set();
      // Clear versions so we don't show versions from another chapter/scene.
      this.versions = [];
      // Reset history filter so we load all types for the new chapter and can restore Proofread state
      this.historyFilterType = null;
      // The baseline status is book-wide: drop the previous book's snapshot (cancelling any status GET in
      // flight) and reload it only on a book change (including the initial mount). This outer `if` also
      // opens on a chapter/scene switch, which cannot change it, so reloading there is a duplicate GET.
      if (changes['bookId']) {
        this.resetStyleBaselineStatus();
        this.loadStyleBaselineStatus();
      }
      if (this.bookId && this.chapterId) {
        this.loadHistory();
        // Eagerly load versions for the new context so Versions tab and
        // version-related helpers (isVersionReverted / isVersionLocked)
        // have up-to-date data regardless of the currently active sub-tab.
        this.loadVersions();
      }
    }
    // Chunk thresholds are language-dependent (dense scripts chunk at a lower word count than the Latin
    // ceiling), so re-fetch them when the language switches so the async-vs-sync decision keeps matching the
    // server. ngOnInit does the initial load, so skip the first change to avoid a duplicate request.
    if (changes['bookLanguage'] && !changes['bookLanguage'].isFirstChange()) {
      this.loadChunkThresholds();
    }
    // The style baseline status is per-language; re-read it when the book language changes (independent of
    // chapter). Drop the OLD-language snapshot FIRST so a late response for the superseded language cannot
    // bleed into the new language's status. The bookId-change branch above already resets+reloads it; this
    // covers a language-only change.
    if (changes['bookLanguage'] && !changes['bookId'] && this.bookId) {
      this.resetStyleBaselineStatus();
      this.loadStyleBaselineStatus();
    }
    if (changes['documentText']) {
      if (this.lastAnalysisDocumentText && this.documentText !== this.lastAnalysisDocumentText) {
        this.offsetsDirty = true;
      }
      // Only restore when we have no suggestions yet and document text is for the current chapter/scene,
      // and we haven't already restored for this context (avoids re-diffing on every edit). Skip while a
      // streaming Proofread is finalizing: the synthetic row carries client-diff resultText but not yet the
      // server reliability flag, so diffing it now would emit highlights, consume the auto-show one-shot, and
      // flash bogus cards for an unreliable run before the deferred loadHistory path can suppress them.
      if (
        !this.hasRestoredProofreadForCurrentContext &&
        !this.proofreadFinalizing &&
        this.proofreadSuggestions.length === 0 &&
        this.documentMatchesCurrentContext &&
        this.documentText
      ) {
        this.restoreProofreadStateFromLatestResult();
      }

      // For Line Edit, when we have a latestResult and the document now matches the current context,
      // restore run-tab suggestions once (so offsets are computed against the correct document).
      if (
        this.latestResult &&
        (this.latestResult.analysisType || this.latestResult.type) === 'LineEdit' &&
        !this.hasRestoredLineEditForCurrentContext &&
        this.lineEditRunSuggestions.length === 0 &&
        this.documentMatchesCurrentContext &&
        this.documentText
      ) {
        this.restoreLineEditStateFromResult(this.latestResult);
        this.hasRestoredLineEditForCurrentContext = true;
      }

      // For LinguisticAnalysis consistency issues, restore run-tab suggestions once the document
      // matches the current context (so navigate offsets are validated against the right document).
      if (
        this.latestResult &&
        (this.latestResult.analysisType || this.latestResult.type) === 'LinguisticAnalysis' &&
        !this.hasRestoredConsistencyForCurrentContext &&
        this.consistencyRunSuggestions.length === 0 &&
        this.documentMatchesCurrentContext &&
        this.documentText
      ) {
        this.restoreConsistencyStateFromResult(this.latestResult);
        this.hasRestoredConsistencyForCurrentContext = true;
      }

      // Offset-recompute: when documentText becomes available and existing Line Edit
      // suggestions have null offsets (e.g. from salvaged JSON parsed before the editor
      // loaded), re-run offset mapping so "Show" can use precise navigation.
      if (
        this.documentText &&
        this.lineEditRunSuggestions.length > 0 &&
        this.lineEditRunSuggestions.some(s => s.startOffset == null || s.endOffset == null)
      ) {
        this.recomputeLineEditOffsets();
      }
    }
  }

  /**
   * When we have a Proofread latestResult and document text for the current chapter,
   * restore proofread suggestions and emit ranges so highlights show. The cards come from
   * {@link proofreadSuggestionsOf}. Filters out suggestions that are already accepted or set aside so
   * they don't reappear on Run tab. `keepShown`: see {@link addMissingCards}.
   */
  private restoreProofreadStateFromLatestResult(keepShown = false): void {
    if (!this.latestResult) return;
    const type = this.latestResult.analysisType || this.latestResult.type;
    if (type !== 'Proofread') return;

    // Read-and-clear the streaming auto-show request: a freshly-completed streaming proofread deferred
    // surfacing to this method, so this is where we honor its "open the first suggestion" intent. Clear
    // it unconditionally (even on the unreliable early-return) so an unrelated later restore - a context
    // switch, a History click - never inherits a stale request, and an unreliable run never auto-shows.
    const autoShowFirst = this.autoShowFirstProofreadAfterRestore;
    this.autoShowFirstProofreadAfterRestore = false;

    // Unreliable proofread (empty / unrelated / dropped-span): do not surface the (bogus) suggestions or
    // their document highlights when restoring from History/context - matches the live Run-tab behavior.
    if (this.latestResult.proofreadResultUnreliable) {
      this.proofreadSuggestions = [];
      this.hasRestoredProofreadForCurrentContext = true;
      this.offsetsDirty = true;
      this.emitSuggestionRanges(); // re-emit empty => clears any highlights
      return;
    }

    const all = this.proofreadSuggestionsOf(this.latestResult);
    if (!all) return;

    const open = all.filter(s => {
      if (s.id && this.settledSuggestions.has(s.id)) return false;
      const outcome = (s.outcome || '').toLowerCase();
      // Treat Reverted as actionable again on the Run tab:
      // only hide Accepted and the set-aside outcomes.
      if (outcome === 'accepted' || isSetAsideOutcome(outcome)) return false;
      const key = this.suggestionKeyService.proofreadSuggestionKey(this.latestResult!, s);
      return !this.acceptedProofreadHistoryKeys.has(key) && !this.dismissedProofreadHistoryKeys.has(key);
    });
    const cards = keepShown ? this.addMissingCards(this.proofreadSuggestions, open, this.latestResult) : open;
    if (cards === this.proofreadSuggestions) return;
    this.proofreadSuggestions = cards;
    this.hasRestoredProofreadForCurrentContext = true;
    this.offsetsDirty = true;
    this.emitSuggestionRanges();
    if (autoShowFirst) this.autoShowFirstSuggestion();
  }

  /**
   * Restore Line Edit suggestions for the Run tab from the given result.
   * Prefers server-side suggestions (including outcome), and falls back to structuredResult
   * when no suggestions DTOs exist. Filters out suggestions that are already accepted or
   * set aside ({@link isSetAsideOutcome}) so they don't reappear on the Run tab. `keepShown`: see
   * {@link addMissingCards}.
   */
  private restoreLineEditStateFromResult(result: AnalysisResultDto, keepShown = false): void {
    if ((result.analysisType || result.type) !== 'LineEdit') return;

    const mapped = this.mapDtoSuggestions(result).filter(s => !isConsistencySuggestion(s));
    const base: AnalysisSuggestion[] = mapped.length
      ? mapped
      : (() => {
          // The structuredResult chips are model output, never seen by the server-row filter in
          // `mapDtoSuggestions`, so this fallback (also reached when that filter emptied `mapped`) must
          // apply the same shared predicate or whitespace-only rows come straight back.
          const lineEdit = this.getLineEdit(result);
          return lineEdit
            ? this.lineEditParser.toLineEditSuggestionsWithOffsets(
                lineEdit.suggestions.filter(s => !isWhitespaceOnlySuggestion(s.original, s.suggested)),
                this.documentText)
            : [];
        })();

    const open = base.filter(s => {
      if (s.id && this.settledSuggestions.has(s.id)) return false;
      const outcome = (s.outcome || '').toLowerCase();
      if (outcome === 'accepted' || isSetAsideOutcome(outcome)) {
        return false;
      }
      const key = this.suggestionKeyService.lineEditSuggestionKey(result, {
        original: s.original,
        suggested: s.suggested
      });
      return !this.acceptedLineEditKeys.has(key) && !this.dismissedLineEditKeys.has(key);
    });
    const cards = keepShown ? this.addMissingCards(this.lineEditRunSuggestions, open, result) : open;
    if (cards === this.lineEditRunSuggestions) return;
    this.lineEditRunSuggestions = cards;
    this.hasRestoredLineEditForCurrentContext = true;
    this.offsetsDirty = true;
    this.emitSuggestionRanges();
  }

  /**
   * Restore consistency (register/tense/POV) suggestions for the Run tab from a LinguisticAnalysis result.
   * These are navigate-only AnalysisSuggestion rows (empty suggested, category consistency-*). Sourced ONLY
   * from result.suggestions so there is a single source of truth (NOT from the structuredResult chips).
   * Filters out already accepted or set-aside items so they don't reappear on the Run tab.
   * Keeps null-offset fallback items (descriptive, non-navigable) so the user still sees them.
   * `keepShown`: see {@link addMissingCards}.
   */
  private restoreConsistencyStateFromResult(result: AnalysisResultDto, keepShown = false): void {
    if ((result.analysisType || result.type) !== 'LinguisticAnalysis') return;

    // mapDtoSuggestions never filters by length, so a long consistency span still comes through as a real signal.
    const mapped = this.mapDtoSuggestions(result).filter(s => isConsistencySuggestion(s));

    const open = mapped.filter(s => {
      if (s.id && this.settledSuggestions.has(s.id)) return false;
      const outcome = (s.outcome || '').toLowerCase();
      if (outcome === 'accepted' || isSetAsideOutcome(outcome)) {
        return false;
      }
      const key = this.suggestionKeyService.lineEditSuggestionKey(result, {
        original: s.original,
        suggested: s.suggested
      });
      return !this.dismissedConsistencyKeys.has(key);
    });
    const cards = keepShown ? this.addMissingCards(this.consistencyRunSuggestions, open, result) : open;
    if (cards === this.consistencyRunSuggestions) return;
    this.consistencyRunSuggestions = cards;
    this.hasRestoredConsistencyForCurrentContext = true;
    this.offsetsDirty = true;
    this.emitSuggestionRanges();
  }

  /**
   * The shown cards of a result that was read again, plus the open ones they lack (a reverted suggestion), each in
   * its place in the result's order. A shown card stays the object it is: its range has followed the text, and a
   * vote or a half-written note lives on it. Returns `shown` itself when it lacks none. A card with no stored id
   * cannot be told apart from a shown one, so only an empty list takes those.
   */
  private addMissingCards(
    shown: AnalysisSuggestion[], open: AnalysisSuggestion[], result: AnalysisResultDto
  ): AnalysisSuggestion[] {
    if (!shown.length) return open;
    const shownIds = new Set(shown.map(s => s.id));
    const missing = open.filter(s => s.id && !shownIds.has(s.id));
    if (!missing.length) return shown;
    const order = new Map((result.suggestions ?? []).map(dto => [dto.id, dto.orderIndex]));
    const placeOf = (s: AnalysisSuggestion) => order.get(s.id!) ?? -1;
    const cards = [...shown];
    for (const card of missing) {
      const next = cards.findIndex(c => placeOf(c) > placeOf(card));
      cards.splice(next < 0 ? cards.length : next, 0, card);
    }
    return cards;
  }

  /** Is `next` the result of the run `shown` came from: the same row, or the stored row of a streamed result? */
  private isSameRun(shown: AnalysisResultDto | null, next: AnalysisResultDto): boolean {
    if (!shown) return false;
    if (shown.id || !next.id) return shown.id === next.id;
    return (shown.analysisType || shown.type) === (next.analysisType || next.type)
      && !this.analysisResultIdsBeforeRun.has(next.id);
  }

  /** True when documentText is known to be for the current chapter/scene (so safe to restore from latestResult). */
  private get documentMatchesCurrentContext(): boolean {
    if (this.documentChapterId !== this.chapterId) return false;
    return (this.documentSceneId ?? null) === (this.sceneId ?? null);
  }

  /**
   * Canonical language code (lowercase base code, e.g. `en-US` -> `en`) sent with the chunk-threshold
   * fetch and the run context; the style-baseline read uses `baselineLanguage` instead. It uses the
   * reattach seam's `normalizeLang`, so a
   * locale-tagged bookLanguage (`He`, `en-US`) cannot diverge the chunk-threshold fetch from the run.
   */
  private get language(): string {
    return normalizeLang(this.bookLanguage);
  }

  /**
   * Read this context's analyses.
   *
   * Every read goes into ONE slot ({@link historySub}) and cancels the read in flight there, so only the
   * LAST ISSUED read writes `allAnalyses` (by recency, not key); the stale guard still runs FIRST in both
   * handlers, for a newest read whose chapter the user has since left. `mergeWithExisting` is the
   * surviving read's: the caller that spoke last decides whether this session's Accepted/Dismissed sets
   * are kept.
   *
   * Both handlers lower `proofreadFinalizing` when they resolve (the success handler keeps it raised while
   * finalize retries remain), as do `ngOnChanges` on a context change and `prepareForRun`. A cancel
   * destroys the handlers, but outside `ngOnDestroy` a cancel only happens when a new read is issued in
   * the same statement, so it hands the latch on instead of stranding it. The retry timer re-issues
   * `loadHistory(true)` fresh, so a cancel never orphans it: do NOT clear the timer at the cancel point
   * (that kills a working retry chain). It is cleared where its window ends: these handlers,
   * `ngOnChanges`, `prepareForRun` and `ngOnDestroy`.
   */
  private loadHistory(mergeWithExisting = false): void {
    if (!this.bookId || !this.chapterId) return;
    const loadingChapterId = this.chapterId;
    const loadingSceneId = this.sceneId ?? undefined;
    // Cancel the read this one replaces BEFORE issuing, so two answers for the same key can never race.
    this.historySub?.unsubscribe();
    this.historySub = this.analysisService
      // Always load the full unfiltered history for this chapter/scene; historyFilterType
      // is applied client-side so allAnalyses remains a complete dataset for other logic.
      .getHistory(this.bookId, this.chapterId, undefined, this.sceneId ?? undefined)
      .subscribe({
      next: (items) => {
        // Ignore if user switched chapter/scene before this response. This MUST run before we touch
        // proofreadFinalizing: a late response from a prior navigation must not end the new context's
        // finalizing window.
        if (this.chapterId !== loadingChapterId || (this.sceneId ?? undefined) !== loadingSceneId) return;
        const fromApi = items ?? [];
        // allAnalyses should always reflect the latest full server state for this chapter/scene
        // (all types, Active + Archived). Replace it on each load to avoid stale or type-filtered data.
        const shouldMerge = mergeWithExisting;
        this.allAnalyses = fromApi;
        // Use the current historyFilterType at response time so we don't override
        // a user filter change that happened while this request was in flight.
        this.rebuildHistoryFromAllAnalyses();
        // Full reload: clear outcome key sets so displayed state is exactly what the API returned (avoids stale Reverted/Accepted and duplicate display).
        // A merging read (`mergeWithExisting`) keeps the in-memory Accepted/Dismissed sets so the
        // current session's state is preserved; the filter fallback is a full reload and clears them.
        if (!shouldMerge) {
          this.acceptedProofreadHistoryKeys = new Set();
          this.dismissedProofreadHistoryKeys = new Set();
          this.acceptedLineEditKeys = new Set();
          this.dismissedLineEditKeys = new Set();
          // Consistency items are dismiss-only (navigate-only cards, no Accept). A full reload is
          // meant to reset session outcome state to exactly what the server returned, so the
          // in-memory dismissed-consistency set must be cleared too; otherwise reloaded history can
          // still hide consistency items via stale keys from a previous run.
          this.dismissedConsistencyKeys = new Set();
        }
        // The newest persisted (has-id) analysis row for the selected type. Active rows win over
        // archived; ties broken by createdAt desc.
        const persistedForType: AnalysisResultDto | null = (() => {
          const activeForType = this.activeAnalyses.filter(
            r => (r.analysisType || r.type) === this.selectedAnalysisType
          );
          const allForType = this.allAnalyses.filter(
            r => (r.analysisType || r.type) === this.selectedAnalysisType
          );
          const candidates = (activeForType.length ? activeForType : allForType).slice();
          candidates.sort(
            (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
          );
          return candidates[0] ?? null;
        })();

        // A synthetic streaming result has no id and carries only resultText/structuredResult - never
        // the AnalysisSuggestion DTOs. Consistency cards are sourced ONLY from result.suggestions, so a
        // LinguisticAnalysis run must adopt the persisted API row (which carries those suggestions) once
        // it is available; otherwise Run + History show no consistency issues. Proofread/LineEdit keep
        // the synthetic result because their Run tab is driven by resultText, not server suggestions.
        const syntheticStreaming =
          this.latestResult && !this.latestResult.id &&
          (this.latestResult.analysisType || this.latestResult.type) === this.selectedAnalysisType
            ? this.latestResult
            : null;
        const syntheticType = syntheticStreaming
          ? (syntheticStreaming.analysisType || syntheticStreaming.type)
          : null;

        // This run's own persisted row has replicated into the response when the newest row of the selected
        // type carries a brand-new id (one not seen before the run started).
        const runRowArrived =
          !!persistedForType && !!persistedForType.id
          && !this.analysisResultIdsBeforeRun.has(persistedForType.id);

        // While finalizing a streaming Proofread, the reliability flag lives ONLY on this run's
        // persisted row. If that row has not replicated yet, surfacing the synthetic's client diff would
        // expose an unreliable run's bogus deletion flood. So keep finalizing and retry a few times to wait
        // the row out; only once retries are exhausted do we give up and surface optimistically (a reliable
        // run shows its edits; an unreliable run that never replicates is the rare worst case, matching the
        // history-error fallback).
        if (this.proofreadFinalizing && syntheticType === 'Proofread' && !runRowArrived) {
          if (this.proofreadFinalizeRetriesLeft > 0) {
            this.proofreadFinalizeRetriesLeft--;
            this.clearProofreadFinalizeRetryTimer();
            this.proofreadFinalizeRetryTimer = setTimeout(() => this.loadHistory(true), this.proofreadFinalizeRetryMs);
            this.cdr.detectChanges();
            return;
          }
          // fall through: retries exhausted, resolve optimistically below.
        }

        // The async step this context's finalizing window was waiting on has now resolved for THIS request
        // (only after the stale guard). Clear it before the restore below surfaces the real state.
        this.proofreadFinalizing = false;
        this.clearProofreadFinalizeRetryTimer();

        // Only adopt the persisted row when it is THIS run's row, i.e. an id that did not exist before
        // the run started. Without this guard, a response that does not yet contain the just-completed
        // run (replica lag, a stale/cached GET) would replace the fresh synthetic result with the
        // PREVIOUS persisted analysis, so the Run tab would show an older structured view + consistency
        // cards instead of the output the user just received. When the run's row has not arrived yet we
        // keep the synthetic result; a later loadHistory adopts the persisted row once it appears.
        const replaceSyntheticWithPersisted =
          !!syntheticStreaming
          && !!persistedForType
          && !!persistedForType.id
          && !this.analysisResultIdsBeforeRun.has(persistedForType.id)
          && (syntheticType === 'LinguisticAnalysis'
              || (syntheticType === 'Proofread' && !!persistedForType.proofreadResultUnreliable));

        // Prepend the synthetic streaming run so it appears in History and its Accepted/Dismissed keys
        // match - but NOT when we are about to replace it with the persisted row, or the same run would
        // show twice (the synthetic copy without consistency cards).
        if (this.latestResult && !this.latestResult.id && !replaceSyntheticWithPersisted) {
          const latestType = this.latestResult.analysisType || this.latestResult.type;
          if (!this.historyFilterType || latestType === this.historyFilterType) {
            this.history = [this.latestResult, ...this.history];
          }
        }

        // Decide which result is "latest" for the Run tab: keep a synthetic streaming result for this
        // pass (unless it is being replaced by the persisted row), else prefer the newest persisted row
        // of the selected type so the Run tab never shows a different type than the picker.
        const latestCandidate: AnalysisResultDto | null =
          (syntheticStreaming && !replaceSyntheticWithPersisted) ? syntheticStreaming : persistedForType;
        if (latestCandidate) {
          let shouldUpdateLatest = false;
          // Swapping a synthetic streaming result for its persisted row is intentional even though the
          // persisted row's server createdAt predates the synthetic client timestamp, so force it.
          if (!this.latestResult || replaceSyntheticWithPersisted) {
            shouldUpdateLatest = true;
          } else {
            const existingTime = new Date(this.latestResult.createdAt).getTime();
            const candidateTime = new Date(latestCandidate.createdAt).getTime();
            if (candidateTime >= existingTime) {
              shouldUpdateLatest = true;
            }
          }
          if (shouldUpdateLatest) {
            const isOtherResult = this.latestResult?.id !== latestCandidate.id;
            // The time on screen is the replaced result's.
            if (!this.isSameRun(this.latestResult, latestCandidate)) this.lastRunDurationLabel = null;
            this.latestResult = latestCandidate;
            const latestType = this.latestResult.analysisType || this.latestResult.type;
            if (this.documentMatchesCurrentContext && this.documentText) {
              // On the Run tab the cards of the SAME result stay, and only gain the open ones they lack. Cards
              // of another result are replaced, or acting on one would be stored against a superseded row.
              const keepShown = !isOtherResult && this.activeSubTab === 'run';
              if (latestType === 'Proofread') this.restoreProofreadStateFromLatestResult(keepShown);
              else if (latestType === 'LineEdit') this.restoreLineEditStateFromResult(this.latestResult, keepShown);
              else if (latestType === 'LinguisticAnalysis') this.restoreConsistencyStateFromResult(this.latestResult, keepShown);
            }
          }
        }
        this.resolveRunOutcome();
        this.cdr.detectChanges();
      },
      error: () => {
        // Ignore a late failure from a prior navigation: it must not touch the new context's finalizing
        // state or restore into it.
        if (this.chapterId !== loadingChapterId || (this.sceneId ?? undefined) !== loadingSceneId) return;
        // History load failed, so we can no longer adopt the authoritative server row. Resolve the
        // finalizing state and fall back to surfacing the client diff from the synthetic result, so the Run
        // tab never gets stuck on a premature "No changes needed" when the run actually produced edits.
        // Reliability is unknown without history, so we optimistically show the model's edits rather than
        // leave the user with no result.
        const wasFinalizing = this.proofreadFinalizing;
        this.proofreadFinalizing = false;
        this.proofreadFinalizeRetriesLeft = 0;
        this.clearProofreadFinalizeRetryTimer();
        if (
          wasFinalizing
          && this.latestResult
          && (this.latestResult.analysisType || this.latestResult.type) === 'Proofread'
          && this.documentMatchesCurrentContext
          && this.documentText
          && this.proofreadSuggestions.length === 0
        ) {
          this.restoreProofreadStateFromLatestResult();
        }
        this.resolveRunOutcome();
        this.cdr.detectChanges();
      }
    });
  }

  /**
   * A history read answered. If it was awaited after a lost run and brought no newer cards (no new result, or
   * the read failed too), the earlier ones go back; the next read that finds a newer result replaces them.
   */
  private resolveRunOutcome(): void {
    if (!this.runOutcomePending) return;
    this.runOutcomePending = false;
    this.restoreRunTabAfterFailedRun();
  }

  /** Recompute activeAnalyses and history from the current allAnalyses, honoring the given history filter. */
  private rebuildHistoryFromAllAnalyses(filterType: string | null = this.historyFilterType): void {
    // Always work from a createdAt-descending view so History ordering stays stable
    // even if the API response order changes or we prepend results locally.
    const sorted = [...this.allAnalyses].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
    // Cache Active analyses (by status) for re-analysis lifecycle checks.
    this.activeAnalyses = sorted.filter(r => (r.status || '').toLowerCase() === 'active');
    // History should reflect all runs (Active + non-Active) in newest-first order.
    const base = sorted;
    this.history = filterType
      ? base.filter(r => (r.analysisType || r.type) === filterType)
      : base.slice();
  }


  runAnalysis(): void {
    if (!this.bookId || !this.chapterId || !this.canRun || this.isRunningForCurrentContext) return;
    const pending = this.getPendingSuggestionCountForActive();
    const scope = this.sceneId ? 'scene' : 'chapter';
    if (!this.orchestrationService.confirmReanalysisIfPendingSuggestions(pending, scope, this.language)) return;

    this.prepareForRun();
    const ctx = this.buildRunContext();
    this.runSubscription?.unsubscribe();
    // `startRun`, not `runAnalysisAfterSave`: the service subscribes the run and hands back a multicast
    // view of it, so unsubscribing (this panel destroyed by a tab switch) does NOT cancel the analysis.
    // `startRun` itself discards the previously owned run: one owned run at a time.
    const events$ = this.orchestrationService.startRun(ctx, this.saveBeforeRun);
    this.startedRunKey = this.orchestrationService.activeRun
      ? `run:${this.orchestrationService.activeRun.runId}`
      : null;
    this.runSubscription = events$.subscribe({
      next: (event) => this.handleRunEvent(event),
      error: () => this.onRunFinished(),
      complete: () => this.onRunFinished()
    });
  }

  /**
   * Outside the start budget (`withStartTimeout` in `analysis-run-orchestration.service.ts`):
   * `doRunStreaming` is unbounded because this method has no template caller. Before wiring it to a
   * control, give it its own start-budget decision; it does not inherit `runAnalysis`'s.
   */
  runStreaming(): void {
    if (!this.bookId || !this.chapterId || !this.canRun || this.isRunningForCurrentContext) return;
    const pending = this.getPendingSuggestionCountForActive();
    const scope = this.sceneId ? 'scene' : 'chapter';
    if (!this.orchestrationService.confirmReanalysisIfPendingSuggestions(pending, scope, this.language)) return;

    const ctx = this.buildRunContext();
    this.prepareForRun();
    // The streaming path has no orchestration-level "status" event of its own (unlike
    // runAnalysisAfterSave, which prepends one), so synthesize the SAME event shape here rather than a
    // second output channel. The dialog's state (a) message reads it off the one stream.
    this.runEvent.emit({
      kind: 'status',
      message: this.orchestrationService.emitInitialStatusForRun(ctx, true),
    });

    const startStreaming = () => {
      this.runSubscription?.unsubscribe();
      this.runSubscription = this.orchestrationService.doRunStreaming(ctx).subscribe({
        next: (event) => this.handleRunEvent(event),
        error: () => this.onRunFinished(),
        complete: () => this.onRunFinished()
      });
    };

    if (this.saveBeforeRun) {
      this.saveBeforeRun()
        .then(startStreaming)
        .catch(() => {
          // The save rejected, so the run never starts and no subscription is ever created: this is the
          // ONE terminal route that cannot reach the subscription's error/complete handlers. Route it
          // through the same terminal as every other ending rather than half-clearing the flags here.
          this.onRunFinished();
        });
    } else {
      startStreaming();
    }
  }

  private prepareForRun(): void {
    this.isRunning = true;
    this.asyncJobInFlight = false;
    this.asyncBannerActiveForRun = false;
    // Capture the origin chapter/scene of THIS run so a late async terminal that arrives after a context
    // switch can be recognized and dropped (see onRunResultReceived). Snapshotting at run start mirrors the
    // loadHistory pattern of capturing loadingChapterId/loadingSceneId from the request.
    this.runOriginChapterId = this.chapterId;
    this.runOriginSceneId = this.sceneId ?? null;
    // The rest of the held-failure key, snapshotted in the SAME tick. See the field declarations for
    // why the four move together.
    this.runOriginBookId = this.bookId ?? null;
    this.runOriginAnalysisType = this.selectedAnalysisType;
    this.setRunError(null);
    this.runOutcomePending = false;
    this.streamingText = '';
    this.proofreadSuggestions = [];
    this.lineEditRunSuggestions = [];
    this.consistencyRunSuggestions = [];
    this.staleSuggestionIds = new Set();
    this.hasRestoredLineEditForCurrentContext = false;
    this.hasRestoredConsistencyForCurrentContext = false;
    this.autoShowFirstProofreadAfterRestore = false;
    this.proofreadFinalizing = false;
    this.proofreadFinalizeRetriesLeft = 0;
    this.clearProofreadFinalizeRetryTimer();
    this.emitSuggestionRanges();
    this.analysisStarted.emit();
    // Snapshot the persisted result ids that exist BEFORE this run. After a streaming run, this lets
    // loadHistory recognize the run's own persisted row (a brand-new id) and avoid swapping the fresh
    // synthetic result for an OLDER analysis that merely happens to be the newest one in the response.
    this.analysisResultIdsBeforeRun = new Set(
      this.allAnalyses.map(r => r.id).filter((id): id is string => !!id)
    );
    this.runStartedAt = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    this.lastRunDurationLabel = null;
    // Drop the previous run's job id so the in-panel bar can never mirror a stale job.
    this.currentRunJobId = null;
    // And the previous run's identity, so `serviceOwnsCurrentRun()` (which decides whether ngOnDestroy
    // still owes the host a terminal) cannot answer about a run that is over. `runAnalysis` re-stamps it
    // once the service owns the new run; the streaming path never does, so it keeps the destroy-time terminal.
    this.startedRunKey = null;
  }

  private buildRunContext(): AnalysisRunContext {
    const base: AnalysisRunContext = {
      bookId: this.bookId!,
      chapterId: this.chapterId!,
      sceneId: this.sceneId,
      selectedAnalysisType: this.selectedAnalysisType,
      language: this.language,
      documentText: this.documentText
    };
    if (this.chunkThresholds) {
      base.proofreadChunkTargetWords = this.chunkThresholds.proofreadChunkTargetWords;
      base.lineEditChunkTargetWords = this.chunkThresholds.lineEditChunkTargetWords;
    }
    return base;
  }

  private handleRunEvent(event: AnalysisRunEvent): void {
    // Fan the raw event out to the host FIRST, so the run dialog sees the lifecycle in the order it
    // happened. `streaming-token` is excluded (high-volume, no host surface reads it). This carries
    // LIFECYCLE only: no host surface consumes the `progress` percent, the registry owns that number.
    // The two RESULT events are fanned out from their own case below, still from this synchronous call
    // and before onRunResultReceived mutates a field, so the PAYLOAD can depend on whether this panel
    // keeps the result (`resultBelongsToRunOrigin`).
    if (event.kind !== 'streaming-token' && event.kind !== 'sync-result' && event.kind !== 'job-result') {
      this.runEvent.emit(event);
    }

    switch (event.kind) {
      case 'status':
        break;
      case 'progress':
        if (event.rawStatus === 'failed') {
          this.isRunning = false;
          this.asyncJobInFlight = false;
          this.asyncBannerActiveForRun = false;
          // The panel's `.run-error` banner is book-scoped chrome, so it composes from the SAME run-string
          // map the orchestration service and the run dialog use, never a hardcoded English literal.
          this.recordRunErrorForOrigin(runString(this.panelLang, 'runFailed', {
            type: analysisTypeLabelFor(this.panelLang, this.runOriginAnalysisType ?? this.selectedAnalysisType),
          }));
        } else if (event.rawStatus === 'canceled') {
          this.isRunning = false;
          this.asyncJobInFlight = false;
          this.asyncBannerActiveForRun = false;
        }
        break;
      case 'sync-result':
      case 'job-result':
        // Decide the drop BEFORE telling the host. A result about to be discarded must not reach the host
        // as a success: on the sync path nothing was registry-tracked, so the run dialog would latch "Done"
        // at 100% for suggestions never surfaced, and that book-scoped card survives the chapter switch
        // that caused the drop.
        this.runEvent.emit(
          this.resultBelongsToRunOrigin(event.result) ? event : { kind: 'result-dropped' }
        );
        this.onRunResultReceived(event.result);
        break;
      case 'job-started':
        // The registry PUBLISH for this job is not here: it lives in
        // `AnalysisRunOrchestrationService.publishJobToRegistry`, called from the `startRun` subscription
        // that owns the run. This panel is `@if`-mounted and `ngOnDestroy` unsubscribes `runSubscription`,
        // so a dispatch answering after a tab switch would reach a destroyed component and never publish.
        // Only PANEL state remains here, gated on `bookId` because the service declines to publish on the
        // same missing value (and owns that warn): a banner then points `jobById$` at a row that does not exist.
        if (this.bookId) {
          // ONE owner for the three banner fields, the same call a REMOUNTED instance makes when it finds
          // this job still running in the registry. The publish reaches the registry BEFORE this event is
          // fanned out, so on the ordinary path the adopt has usually happened and this call is a no-op by
          // its ledger: the two entry points cannot set the three fields to different things.
          this.adoptAsyncBannerForJob(event.jobId);
        }
        break;
      case 'streaming-token':
        this.streamingText += event.token;
        break;
      case 'streaming-complete':
        this.onStreamingCompleted(event.latestResult);
        break;
      case 'error':
        // Same reason as the result case: this instance has this run's outcome, so the terminal
        // watcher must not treat the run's disappearance as news and refetch history behind the banner.
        this.markOwnRunTerminalHandled();
        this.isRunning = false;
        this.asyncJobInFlight = false;
        this.asyncBannerActiveForRun = false;
        // Routed through the ORIGIN check, as the success case is ({@link resultBelongsToRunOrigin}; see
        // {@link recordRunErrorForOrigin}): writing `runError` straight from here banners a chapter A
        // failure on chapter B.
        this.recordRunErrorForOrigin(event.message, event.resultMayExist === true, event.proofreadRefused === true);
        break;
      case 'run-finished':
      case 'result-dropped':
        // The two PANEL-emitted members: they exist only on the `runEvent` output (emitRunFinished() and
        // the result case above), and this method only sees orchestration observables, so there is
        // nothing to do. The case is written out because "no case" cannot be told from "forgotten".
        break;

      default:
        // Exhaustiveness fence: see assertUnhandledRunEvent. A new member of AnalysisRunEvent must fail
        // the build here until someone decides what this panel does with it.
        assertUnhandledRunEvent(event);
    }
    this.cdr.detectChanges();
  }

  /**
   * Does this terminal result still belong to the context on screen?
   *
   * Runs are non-blocking and this panel instance is REUSED across navigation, so a result can arrive
   * after a chapter/scene switch; applying it would show a wrong-context result AND map the prior
   * chapter's offsets into the new document (a corruption risk on accept). A result whose origin differs
   * from the context at ARRIVAL time is dropped, mirroring the loadHistory guard (a user who left and came
   * back before it landed keeps it). The origin captured at run start wins; the DTO's own
   * chapterId/sceneId is the fallback only when no origin was captured. A dropped result is not lost: on
   * return, the guarded loadHistory re-surfaces the persisted row. {@link onRunResultReceived} and
   * `handleRunEvent` both ask this one predicate: a second copy drifts and tells the host "Done" about a
   * discarded result.
   */
  private resultBelongsToRunOrigin(result: AnalysisResultDto): boolean {
    const originChapterId = this.runOriginChapterId ?? result.chapterId ?? null;
    const originSceneId = this.runOriginChapterId != null
      ? this.runOriginSceneId
      : (result.sceneId ?? null);
    return originChapterId === this.chapterId && originSceneId === (this.sceneId ?? null);
  }

  private onRunResultReceived(result: AnalysisResultDto): void {
    // This instance has the run's result in hand, so the terminal watcher must not refetch history
    // for the same run a moment later when the registry (or the service's owned-run publication) reports
    // the same terminal. Marked even for a result we are about to DROP: the drop is this panel's
    // considered answer for this run, and a refetch would not change it.
    this.markOwnRunTerminalHandled();
    // Always clear the transient run flags so nothing sticks on the current chapter, even for a result we
    // are about to drop. The background job itself keeps its persisted result server-side.
    this.isRunning = false;
    this.asyncJobInFlight = false;
    this.asyncBannerActiveForRun = false;

    if (!this.resultBelongsToRunOrigin(result)) {
      // The host was already told, and told the TRUTH: handleRunEvent asked this same predicate and sent
      // `{ kind: 'result-dropped' }` instead of the result event, so the run dialog abandons its card
      // rather than reporting a success that never reached any surface.
      return;
    }

    this.setRunError(null);
    this.runOutcomePending = false;
    this.allAnalyses = [result, ...this.allAnalyses];
    this.rebuildHistoryFromAllAnalyses();
    this.latestResult = result;
    this.activeSubTab = 'run';
    this.applyProofreadOrLineEditResultToRunTab(result);
    this.lastRunDurationLabel = this.orchestrationService.formatRunDuration(this.runStartedAt, this.language);
  }

  private onStreamingCompleted(latestResult: AnalysisResultDto): void {
    this.isRunning = false;
    // Defensive symmetry: streaming and async-job paths are mutually exclusive today, so this is unreachable for async jobs.
    this.asyncJobInFlight = false;
    this.asyncBannerActiveForRun = false;
    // LinguisticAnalysis streams its structured JSON object, but the synthetic streaming result carries
    // it only as raw resultText. Surface it as structuredResult so the dedicated linguistic view renders
    // deviations/consistency instead of falling back to the "could not parse" raw view.
    if (
      (latestResult.analysisType || latestResult.type) === 'LinguisticAnalysis'
      && !latestResult.structuredResult
      && latestResult.resultText
    ) {
      latestResult.structuredResult = latestResult.resultText;
    }
    this.latestResult = latestResult;
    this.activeSubTab = 'run';
    if (this.selectedAnalysisType === 'Proofread' && this.documentText != null) {
      // The synthetic streaming result carries only resultText, never the server-set
      // proofreadResultUnreliable flag - reliability is decided server-side and only reaches the client on
      // the persisted row. So we cannot tell here whether a CHANGED result is trustworthy. But the client
      // diff still tells us one thing for free: a NON-empty output whose diff is EMPTY means the model echoed
      // the document, i.e. a genuinely clean run (every unreliable failure - empty / unrelated / dropped-span
      // - produces either no usable output or a NON-empty diff). So split the two cases:
      this.proofreadOriginalDocumentByRunKey.set(
        this.suggestionKeyService.proofreadRunKeyForResult(latestResult),
        this.documentText
      );
      const provablyClean = !!this.streamingText && proofreadDiff(this.documentText, this.streamingText).length === 0;
      if (provablyClean) {
        // Genuinely clean: surface the "No changes needed" state immediately - it is correct and needs no
        // server round-trip, so there is no reason to make the user wait on loadHistory.
        this.proofreadSuggestions = [];
        this.hasRestoredProofreadForCurrentContext = true;
        this.offsetsDirty = true;
        this.emitSuggestionRanges();
      } else {
        // Indeterminate (real edits, a bogus dropped-span flood, or empty/absent output): do NOT surface the
        // client-diff cards or highlights now - an unreliable run would flash a flood until loadHistory
        // swapped in the flagged row, and an empty run must not read as clean. Defer surfacing to
        // loadHistory(true) below (which routes through restoreProofreadStateFromLatestResult: reliable ->
        // cards; unreliable -> suppressed), and mark the run as finalizing so the Run tab shows a neutral
        // hint instead of a premature "looks clean".
        this.autoShowFirstProofreadAfterRestore = true;
        this.proofreadFinalizing = true;
        // Budget for loadHistory to wait out replica lag on this run's persisted row before we give up and
        // surface the client diff optimistically (see the loadHistory success handler).
        this.proofreadFinalizeRetriesLeft = this.proofreadFinalizeMaxRetries;
      }
    }
    // Clear the live-stream buffer now the run is complete: the dedicated linguistic/line-edit blocks
    // require !streamingText to render, and runDisplayText falls back to the persisted resultText.
    // restoreProofreadStateFromLatestResult re-derives the diff from latestResult.resultText, so the
    // deferred proofread surfacing does not depend on streamingText surviving this clear.
    this.streamingText = '';
    this.loadHistory(true);
    this.lastRunDurationLabel = this.orchestrationService.formatRunDuration(this.runStartedAt, this.language);
  }

  /** Dismiss the compact async-job banner without cancelling the job (it keeps running in the background). */
  dismissAsyncBanner(): void {
    // Record WHICH jobs the dismissed banner covered, so a registry resume after a
    // poll loss (which releases the one-shot banner ledger) does not put it back on this instance.
    if (this.currentRunJobId) this.bannerDismissedJobIds.add(this.currentRunJobId);
    for (const id of this.observedRunningJobIds) this.bannerDismissedJobIds.add(id);
    this.asyncJobInFlight = false;
    // A dismiss is sticky for the rest of this run: clearing the persistent flag stops ngOnChanges from
    // reconstructing the banner if the user navigates away and back while the job is still running.
    this.asyncBannerActiveForRun = false;
  }

  /**
   * The run's AUTHORITATIVE terminal: the run subscription completed or errored, or the save that had to
   * precede a streaming run rejected so no subscription was ever created.
   *
   * It signals the host on `runEvent`, the channel the host binds: without it the run dialog has no route
   * out of its "Starting..." state for a run that ends without one of the orchestration service's own
   * terminal events (sync-result / job-result / streaming-complete / error).
   */
  private onRunFinished(): void {
    if (!this.isRunning) return;
    this.isRunning = false;
    this.asyncJobInFlight = false;
    this.asyncBannerActiveForRun = false;
    this.emitRunFinished();
    this.cdr.detectChanges();
  }

  /**
   * Put the run's terminal on the ONE channel the host listens to.
   *
   * Emitted directly, not through {@link handleRunEvent}: `'run-finished'` is never produced by an
   * orchestration observable, and handleRunEvent's top-of-method fan-out would emit it a second time.
   * Both callers emit only while `isRunning`, which every real terminal event clears, so it reaches the
   * host only for a run that ended without one: a run never gets two terminals on this channel.
   */
  private emitRunFinished(): void {
    this.runEvent.emit({ kind: 'run-finished' });
  }

  private applyProofreadOrLineEditResultToRunTab(result: AnalysisResultDto): void {
    const type = result.analysisType || result.type;
    if (type === 'Proofread') {
      if (this.documentText != null) {
        this.proofreadOriginalDocumentByRunKey.set(
          this.suggestionKeyService.proofreadRunKeyForResult(result),
          this.documentText
        );
      }
      // An unreliable proofread (empty / unrelated / dropped-span) returns suggestions that are not
      // trustworthy (e.g. a flood of bogus deletions from a dropped span). Do NOT surface them as cards
      // or as document highlights - the Run tab shows the "could not produce a reliable proofread" warning.
      // Clearing the list and re-emitting empty ranges also removes any prior highlights from the editor.
      if (result.proofreadResultUnreliable) {
        this.proofreadSuggestions = [];
        this.hasRestoredProofreadForCurrentContext = true;
        this.offsetsDirty = true;
        this.emitSuggestionRanges();
        return;
      }
      this.proofreadSuggestions = this.proofreadSuggestionsOf(result) ?? [];
      this.hasRestoredProofreadForCurrentContext = true;
      this.offsetsDirty = true;
      this.emitSuggestionRanges();
      this.autoShowFirstSuggestion();
    } else if (type === 'LineEdit') {
      this.restoreLineEditStateFromResult(result);
    } else if (type === 'LinguisticAnalysis') {
      this.restoreConsistencyStateFromResult(result);
    }
  }

  /** Count pending suggestions (no outcome) on Active analyses matching the current selected type.
   * Uses mapDtoSuggestions so the pending count matches what the user actually sees in the UI. */
  private getPendingSuggestionCountForActive(): number {
    if (!this.activeAnalyses?.length) return 0;
    const type = this.selectedAnalysisType;
    let total = 0;

    for (const analysis of this.activeAnalyses) {
      const analysisType = analysis.analysisType || analysis.type;
      if (analysisType !== type) continue;
      // mapDtoSuggestions drops only whitespace-only rows; every other suggestion is a pending candidate.
      const suggestions = this.mapDtoSuggestions(analysis);
      total += suggestions.filter(s => {
        const outcome = (s.outcome || '').toLowerCase();
        return !outcome || outcome === 'pending';
      }).length;
    }

    return total;
  }
}

