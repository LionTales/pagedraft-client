/**
 * An analysis result as the API returns it.
 *
 * DELIBERATELY CARRIES NO MODEL IDENTITY: which model ran is internal IP and changes over time, so the
 * server does not send it. Do not add a `modelName` (provider:model) field: the API's
 * AiTierResultSurfaceDeidentificationTests fails if one comes back on the wire.
 */
export interface AnalysisResultDto {
  id: string;
  chapterId: string;
  jobId?: string | null;
  type: string;
  resultText: string;
  createdAt: string;
  structuredResult?: string | null;
  scope?: string | null;
  analysisType?: string | null;
  sceneId?: string | null;
  bookId?: string | null;
  language?: string | null;
  /** True when the Proofread run produced no changes, including a genuinely clean result. Does not drive the Run-tab warning; proofreadResultUnreliable does. */
  proofreadNoChangesHint?: boolean;
  /** True when the proofread result is untrustworthy (model returned empty or content unrelated to input). Drives the Run-tab "unreliable result" warning; clean text leaves this false. */
  proofreadResultUnreliable?: boolean;
  /**
   * INFORMATIONAL only: this result was produced BEFORE the book's character register last changed, so
   * the character facts the model was given may since have been corrected. Never means the result is
   * wrong; nothing on the server re-runs, archives or invalidates anything because of it.
   *
   * Server-computed at READ time (`register.UpdatedAt` vs `result.CreatedAt`), only for analysis types
   * that pull the register into their prompt (false for any other). False on a FRESH result (`POST
   * .../analyze`); true only on a read-back route (`getHistory`, `getByJob`).
   */
  characterRegisterStale?: boolean;
  /**
   * True on a Hebrew Proofread result built under a spelling mode other than the book's current one. Computed
   * at read time; false on a fresh result and on every other type or language.
   */
  ktivModeStale?: boolean;
  /** Active/Archived status of this analysis result. */
  status?: string | null;
  /** Server-side suggestions for this analysis run (Proofread and Line Edit). */
  suggestions?: AnalysisSuggestionDto[] | null;
}

/**
 * The body of `POST .../analyze`, as this client sends it. The API also accepts `templateId` and
 * `customPrompt` for the Custom pass; the client has no surface that sends either, and adding one back
 * re-opens that surface.
 */
export interface RunAnalysisRequest {
  stream?: boolean;
  /** When using type picker: Proofread, LineEdit, LinguisticAnalysis, LiteraryAnalysis, Summarization */
  analysisType?: string | null;
  language?: string | null;
}

/**
 * EVERY analysis type this client knows how to NAME: the full vocabulary, not the picker's menu.
 *
 * `value` IS THE WIRE VALUE (the API's `AnalysisType` enum) and is never renamed here: `POST .../analyze`
 * carries it, every persisted `AnalysisResult` row holds it, and repair-config and tier-routing keys are
 * looked up by it. `label` is a display string only (see {@link ANALYSIS_TYPE_LABELS}).
 *
 * This list drives the history tab's type-filter chips (what you can FIND) and the task-key partition
 * oracle in `ai-task-key.spec.ts`; {@link STARTABLE_ANALYSIS_TYPES} drives the run-tab picker (what you
 * can START). The API keeps `AnalysisType.Custom` and its persisted rows, so `Custom` stays here or
 * those results lose their filter chip.
 *
 * ADDING A TYPE: add it here, then decide DELIBERATELY whether it is startable too. REMOVING a type from
 * the product: remove it from the startable list only; it stays here while a persisted row can carry it.
 */
export const ANALYSIS_TYPES = [
  { value: 'Proofread', label: 'Proofread' },
  { value: 'LineEdit', label: 'Line Edit' },
  { value: 'LinguisticAnalysis', label: 'Linguistic' },
  { value: 'LiteraryAnalysis', label: 'Literary' },
  { value: 'Summarization', label: 'Chapter recap' },
  { value: 'Custom', label: 'Custom' }
] as const;

/** The element type a `Custom` entry can never satisfy - see {@link StartableAnalysisType} below. */
type NotCustom = { value: 'Custom' };

/**
 * The element type of {@link STARTABLE_ANALYSIS_TYPES}: every member of {@link ANALYSIS_TYPES} except
 * `'Custom'`. Dropping the type guard below fails to compile. The guard's predicate is NOT checked by
 * the compiler: widening it back to the full vocabulary still compiles, and only the spec catches it.
 */
type StartableAnalysisType = Exclude<(typeof ANALYSIS_TYPES)[number], NotCustom>;

/**
 * The passes an author can START: the run-tab picker's buttons, in the order it renders them.
 *
 * A strict subset of {@link ANALYSIS_TYPES}, enforced by {@link StartableAnalysisType} and pinned at
 * runtime by `analysis-labels.spec.ts`. `Custom` is deliberately absent: the Show assistant is the
 * product's ask surface. Custom results stay readable; see {@link ANALYSIS_TYPES}.
 */
export const STARTABLE_ANALYSIS_TYPES: readonly StartableAnalysisType[] =
  ANALYSIS_TYPES.filter((t): t is StartableAnalysisType => t.value !== 'Custom');

/**
 * Shared he/en label maps for analysis types, so every surface that shows a human-readable type label
 * agrees. The Hebrew values are the SHORT forms ('לשוני', 'ספרותי') used on picker buttons.
 *
 * `Summarization` reads "Chapter recap" / "תמצית פרק" so it cannot be confused with the book-level build
 * "Book briefs" / "תקצירי ספר" (which the guides also call "סיכום הספר"): "תמצית פרק" shares no root with
 * "תקציר" (ק.צ.ר), is not "סיכום" (ס.כ.ם), and carries its own scope word, פרק. Native-reviewed, not a
 * draft (`src/docs/HEBREW_NATIVE_REVIEW.md`, section "The renamed pass").
 *
 * The keys are WIRE values: what the client sends, the server persists and a history row carries. Absorb
 * a label change here; renaming a key breaks all three at once.
 */
export const ANALYSIS_TYPE_LABELS: {
  he: Record<string, string>;
  en: Record<string, string>;
} = {
  he: {
    Proofread: 'הגהה',
    LineEdit: 'עריכת שורה',
    LinguisticAnalysis: 'לשוני',
    LiteraryAnalysis: 'ספרותי',
    // Native-reviewed, not a draft. Not 'סיכום': see the collision note above.
    Summarization: 'תמצית פרק',
    Custom: 'מותאם',
  },
  en: {
    Proofread: 'Proofread',
    LineEdit: 'Line Edit',
    LinguisticAnalysis: 'Linguistic',
    LiteraryAnalysis: 'Literary',
    Summarization: 'Chapter recap',
    Custom: 'Custom',
  },
};

/**
 * What the chapter recap pass does and does not feed, rendered in TWO places from this one constant so
 * they cannot drift:
 *  - `pass` on the chapter analysis Run tab, said from the pass's side;
 *  - `briefs` on the book dashboard's book-briefs row, said from the briefs' side and naming the pass by
 *    its label.
 * No em-dash and no en-dash in either sentence. The Hebrew is native-reviewed, not a draft
 * (`src/docs/HEBREW_NATIVE_REVIEW.md`, section "The renamed pass").
 */
export const CHAPTER_RECAP_RELATIONSHIP: {
  pass: { he: string; en: string };
  briefs: { he: string; en: string };
} = {
  pass: {
    he: 'מתמצת את הפרק הזה עבור הקריאה שלכם. אינו מזין את תקצירי הספר.',
    en: 'Summarizes this chapter for you to read. It does not feed the book briefs.',
  },
  briefs: {
    he: 'תקצירי הספר הם בנייה נפרדת. הרצת "תמצית פרק" על כל פרק בנפרד אינה מפיקה אותם.',
    en: 'The book briefs are a separate build. Running Chapter recap on every chapter does not produce them.',
  },
};

/** Unified suggestion model used in the UI for Proofread and Line Edit. */
export interface AnalysisSuggestion {
  id?: string;
  startOffset?: number | null;
  endOffset?: number | null;
  original: string;
  suggested: string;
  reason?: string;
  category?: string;
  explanation?: string;
  outcome?: string | null;
  contextBefore?: string;
  contextAfter?: string;
  stale?: boolean;
  ruleId?: string | null;
}

/**
 * True when a suggestion is a linguistic *consistency* issue (register / tense / POV shift),
 * identified by its `category` starting with `consistency-`. Used as the single discriminator that
 * keeps the three suggestion families (proofread / line-edit / consistency) disjoint:
 * line-edit's own `consistency` category is an EXACT match (no trailing `-`), so it is NOT a
 * consistency issue under this predicate and the families never double-count.
 */
export function isConsistencySuggestion(s: { category?: string | null } | null | undefined): boolean {
  return (s?.category ?? '').toLowerCase().startsWith('consistency-');
}

/** What became of a suggestion, by the server's names. A pending one has none. */
export type SuggestionOutcome =
  | 'Accepted'
  | 'Dismissed'
  | 'Reverted'
  | 'Superseded'
  /** The text under it changed before the author judged it. Written by the app, never by a click on Dismiss. */
  | 'Outdated';

const SET_ASIDE_OUTCOMES: readonly string[] = ['dismissed', 'superseded', 'outdated'];

/**
 * True when a suggestion is off the table without having been applied: the author dismissed it, a new run
 * replaced it, or its text changed under it. These show alike, so every view asks here rather than by name.
 */
export function isSetAsideOutcome(outcome: string | null | undefined): boolean {
  return SET_ASIDE_OUTCOMES.includes((outcome ?? '').toLowerCase());
}

/** Server-side suggestion DTO returned from the backend. */
export interface AnalysisSuggestionDto {
  id: string;
  analysisResultId: string;
  originalText: string;
  suggestedText: string;
  startOffset: number;
  endOffset: number;
  reason?: string | null;
  category?: string | null;
  explanation?: string | null;
  outcome?: string | null;
  orderIndex: number;
  contextBefore?: string | null;
  contextAfter?: string | null;
  /** The deterministic rule that produced this suggestion; null for a model suggestion. */
  ruleId?: string | null;
}

export interface AnalysisProgressDto {
  jobId: string;
  analysisType: string;
  scope: string;
  bookId?: string | null;
  chapterId?: string | null;
  sceneId?: string | null;
  status: string;
  currentChunk: number;
  totalChunks: number;
  completedChunks: number;
  message: string;
  estimatedCompletionPercent: number;
  /**
   * Server-owned time remaining, in seconds. Non-null ONLY on a whole-book proofread PARENT (the one
   * job whose plan has uneven word counts the client cannot see); null on every other kind. Absent on
   * an older API: read it as null. For that same parent `estimatedCompletionPercent` is word-weighted
   * while `currentChunk` / `completedChunks` / `totalChunks` stay CHAPTERS.
   */
  estimatedRemainingSeconds?: number | null;
  /**
   * Whole-book REVIEW build shape, populated ONLY on a BookReview build's TERMINAL progress poll; absent or
   * null on every other progress route and before the terminal. The persisted status probe reports these as
   * 0/false, so the review status row captures them at the terminal to keep the "N windows[, continuity
   * pass]" detail and the "N windows failed" warning across the post-build status refresh.
   */
  bookReviewWindowCount?: number | null;
  bookReviewRanContinuityReduce?: boolean | null;
  bookReviewFailedWindows?: number | null;
}

export interface StartAnalysisJobResponse {
  jobId: string;
  analysisType: string;
  scope: string;
}

/** Server config for when to use chunked (analysis-jobs) flow; matches API GET /api/config/analysis-chunk-thresholds. */
export interface AnalysisChunkThresholdsDto {
  proofreadChunkTargetWords: number;
  lineEditChunkTargetWords: number;
}

