// ─── Model tier (model-tier-fast-thinking plan, p3-4) ────────────────────────

/** The two tiers. 'fast' is the default for every book and means local, free, private. */
export type AiTierValue = 'fast' | 'thinking';

/**
 * Whether the thinking tier is usable, and if not, why not. Every value is a TOKEN, never a sentence: the
 * server deliberately sends no prose because this client is he/en bilingual and owns the copy. The failure
 * values are kept distinct because they need different sentences and imply different user actions:
 *  - 'routeNotConfigured'        the route is not set up, which an operator can change. With the tier keys absent
 *                                a task whose tier the book chooses SILENTLY runs local; with an address
 *                                setting missing its run would fail; a `tierFixed` task is refused;
 *  - 'providerNotRegistered'     the tier names a provider this server does not have, so a run would fail;
 *  - 'providerCredentialsMissing' the provider has no access configured here, so a run would fail;
 *  - 'taskNotEligible'           PER TASK: this task is off the thinking allowlist (LineEdit, BookReview).
 *                                Permanent product property, nothing to fix;
 *  - 'languageAlwaysFast'        PER TASK: the {task}_{lang} rung outranks the tier rung for this book's
 *                                language (the English-Proofread NO-GO). The fix is the BOOK LANGUAGE, not
 *                                the deployment, which is why it is not folded into routeNotConfigured.
 */
export type AiTierReadiness =
  | 'ready'
  | 'routeNotConfigured'
  | 'providerNotRegistered'
  | 'providerCredentialsMissing'
  | 'taskNotEligible'
  | 'languageAlwaysFast';

/**
 * One user-facing task's tier answer (tier-ux-rework c1/c2). Keyed by the AiTaskType name (`Proofread`,
 * `LineEdit`, `LinguisticAnalysis`, `BookReview`), NOT by AnalysisType: several analysis types route to one
 * task, so resolve an analysis type through {@link resolveAiTaskKey} before matching against this list, or
 * four "different" toggles would secretly be one setting.
 *
 * There is deliberately NO provider/model field anywhere on this payload, and since be-c03 no routing-derived
 * field of any kind. Model identity is internal IP and the server strips it before serializing; do not re-add
 * a "which model" field for debugging. The one that was here, a `processingLocation` token justified as the
 * fact the consent copy could not be written without, was read by nothing and could not have been: it
 * described the task's CURRENT effective tier, which when a consent prompt opens is always 'fast', while
 * consent is a question about the thinking route the user is about to move to.
 */
export interface BookAiTierTaskDto {
  /** The AiTaskType name. */
  task: string;
  /** This task's own override, or null when it INHERITS the book default. null is NOT the same as 'fast'. */
  storedTier: AiTierValue | null;
  /**
   * THE TIER THAT WILL ACTUALLY ROUTE for this task, already clamped server-side (be-c01) - NOT the stored
   * setting and NOT "the override else the book default". A task the tier cannot move (LineEdit, BookReview),
   * one whose book language always stays fast (an English book's Proofread) or one whose thinking route an
   * operator removed reads 'fast' here however the book default is set. A {@link tierFixed} task is the one
   * exception: it reads 'thinking' even while the route is not ready, because its run is refused, not moved. Bind the highlighted option to this
   * and never re-derive it: what was ASKED for is `storedTier` + `fallbackActive`.
   */
  effectiveTier: AiTierValue;
  /** Whether 'thinking' can route FOR THIS TASK. Anything but 'ready' means a PUT of thinking is a 409 (a {@link tierFixed} task takes no PUT). */
  thinkingReadiness: AiTierReadiness;
  /**
   * 'Thinking' was asked for and is NOT being honoured: the per-task form of "fall back visibly, never
   * silently", and a claim about the SETTING rather than about the run. It can be true while `effectiveTier`
   * reads 'fast' - that pairing IS the fallback. It is deliberately false when a book default merely washed
   * over a task that could never honour it, because the `thinkingReadiness` reason covers that case and a
   * warning there would contradict the option beside it.
   */
  fallbackActive: boolean;
  /**
   * No setting moves this task's tier: the book default does not reach it, and a PUT or DELETE naming it is a
   * 400 `taskTierFixed`. {@link BookAiTierDto.consentRequired} is about a CHOICE, so it never applies here.
   * Absent on an API that does not fix any task. Read it through `fixedTierState`.
   */
  tierFixed?: boolean;
}

/** GET/PUT/DELETE /api/books/{bookId}/ai-tier. */
export interface BookAiTierDto {
  bookId: string;
  /** The book-level DEFAULT tier. Since c1 it is a SEED: a task with its own override does not follow it. */
  tier: AiTierValue;
  /** Deployment-wide readiness (the book-default control's verdict). Per-task verdicts live on `tasks`. */
  thinkingReadiness: AiTierReadiness;
  /**
   * The BOOK DEFAULT is 'thinking' but no task it governs uses the tier, so they run on the local models.
   * This is the visible-fallback flag: the UI must render it rather than showing an unqualified "thinking".
   * Scoped to the book default, which is what the book-scope toggle highlights: a per-task opt-in that is not
   * being honoured raises `fallbackActive` on THAT task's row instead, so this flag can never contradict the
   * pill rendered beside it.
   */
  fallbackActive: boolean;
  /**
   * Whether the client must render an explicit consent step before committing a task to 'thinking'. It is a
   * RENDERING instruction driven by deployment topology (in a hosted deployment both tiers are already off
   * this machine, so the local-vs-cloud consent step is meaningless there), NOT an authorization gate: the
   * server's 409 on an unroutable 'thinking' request is unchanged and independent of it.
   */
  consentRequired: boolean;
  /** Every user-facing task's stored and effective tier, so a per-task toggle renders the server's answer. */
  tasks: BookAiTierTaskDto[];
}

/**
 * The fields every book payload carries, list or detail. Extracted in Wave 3 / w3 so the two payloads can
 * differ HONESTLY: the list carries the M1 counts and no chapters, the detail carries the chapters and
 * deliberately no counts (one authority per fact, see the API's BookDetailDto doc). Before this split
 * `BookDetailDto extends BookDto`, which would have made the detail payload advertise two count fields the
 * server does not send - a typed lie in exactly the class this wave exists to remove.
 */
export interface BookBaseDto {
  id: string;
  title: string;
  author: string | null;
  language: string;
  createdAt: string;
  updatedAt: string;
  /**
   * The book's model tier. The server NORMALIZES this on the way out, so it is always exactly 'fast' or
   * 'thinking' even though the column is a nullable free string; the client must not re-implement the
   * defensive parse, or the two would eventually disagree about what an unrecognised value means.
   */
  aiTier: AiTierValue;
}

/** 'academy-male' follows the Academy's full-spelling rules; 'as-written' keeps the author's spelling. */
export type HebrewKtivMode = 'academy-male' | 'as-written';

/** Any wire value to a known mode; missing or unrecognised becomes null. */
export function normalizeHebrewKtivMode(value: unknown): HebrewKtivMode | null {
  return value === 'academy-male' || value === 'as-written' ? value : null;
}

/** GET and PATCH /api/books/{bookId}/hebrew-style. Mode fields are read through {@link normalizeHebrewKtivMode}. */
export interface BookHebrewStyleDto {
  /** The stored choice; null when the book follows the app default. */
  hebrewKtivMode: HebrewKtivMode | null;
  /** The mode a proofread of this book runs under now. */
  effectiveKtivMode: HebrewKtivMode;
  /** The mode a book with no stored choice follows. */
  defaultKtivMode: HebrewKtivMode;
  /** True for a Hebrew book; on any other book the mode changes nothing. */
  appliesToBook: boolean;
  /** When the effective mode last changed (ISO); null when it never did. */
  ktivModeChangedAt: string | null;
}

/**
 * GET /api/books (the books list) and POST/PUT /api/books. Carries the two Wave 3 / M1 counts.
 *
 * WHY THEY ARE HERE AND NOT DERIVED: the books list is the one surface where importing is the next action,
 * and it never loads a chapter list. Without these two numbers the stage spine's first stage is
 * uncomputable exactly where it matters, which is how the retired stepper ended up hardcoding a "done".
 * They cost no extra request: the server projects both inside the single books query.
 */
export interface BookDto extends BookBaseDto {
  /** How many chapters the book has. 0 means nothing has been imported yet. */
  chapterCount: number;
  /**
   * How many of those chapters carry text (WordCount > 0). "Has chapter rows" and "has a manuscript" are
   * different states: chapters created empty are not imported in any sense a user would recognise.
   */
  chaptersWithTextCount: number;
}

/**
 * GET /api/books/{bookId}. Carries the chapter list, from which both M1 counts are derivable, so the server
 * deliberately does NOT duplicate them here. A client computing the Import stage on a book surface counts
 * `chapters`; on the books list it reads {@link BookDto.chapterCount} / {@link BookDto.chaptersWithTextCount}.
 */
export interface BookDetailDto extends BookBaseDto {
  chapters: ChapterSummaryDto[];
  /**
   * How many chapters THE EXPORTER could put in a file, computed server-side by
   * `BookExportService.CountExportableChaptersAsync`, scene rule included. That method calls the SAME
   * underlying rule the export endpoints do, `RenderableUnitsOf`, but it is not literally the endpoints' own
   * helper: the endpoints route through `ResolveUnitsFor`, a wrapper one level up that also logs a warning
   * when both copies of a chapter look written. `ResolveUnitsFor` is exactly
   * `WarnIfBothCopiesLookWritten(...); return RenderableUnitsOf(...)`, and today that warning call is a
   * no-op (it returns void and mutates nothing), so the two callers agree - but that agreement is held by
   * TESTS (`BookExportServiceTests.cs`), not by construction. A filter added inside `ResolveUnitsFor`, or a
   * `ConvertSfdtToDocx` failure that leaves the export with zero buffers, would reopen the drift with no
   * compile error.
   *
   * NOT DERIVABLE from {@link ChapterSummaryDto}, which is why it is on the payload while the two M1 counts
   * are not: "carries text" (`wordCount > 0`) and "can be rendered into a document" are different questions,
   * and a book imported and never opened in the editor satisfies the first and fails the second. The stage
   * spine's Export stage used to read `ready` on exactly that book while the export endpoint answered 409
   * `nothingWritten` (w8 / F2). The spine reads this instead.
   *
   * OPTIONAL because an older server does not send it, and because that is the honest degradation: absent
   * means NOT KNOWN, which stage 5 renders as `unknown` rather than as "nothing can be exported". The books
   * list never carries it at all - the count cannot be expressed in SQL and would make the list read every
   * manuscript on it.
   */
  exportableChapterCount?: number;
}

export interface ChapterSummaryDto {
  id: string;
  title: string;
  partName: string | null;
  order: number;
  wordCount: number;
  updatedAt: string;
}

export interface ChapterDto extends ChapterSummaryDto {
  contentSfdt: string;
}

export interface ImportResultDto {
  bookId: string;
  chaptersCreated: number;
  chapters: ChapterSummaryDto[];
}

export interface ImportPreviewChapterDto {
  tempId: string;
  order: number;
  title: string;
  partName: string | null;
  wordCount: number;
  snippet: string;
  sfdtJson: string;
}

export interface ImportPreviewResponseDto {
  bookId: string;
  fileName: string;
  fileSize: number;
  pageCount: number | null;
  chapters: ImportPreviewChapterDto[];
}

export interface ImportConfirmationChapterDto {
  tempId: string;
  title: string;
  partName: string | null;
  order: number;
  include: boolean;
  sfdtJson: string;
}

export interface ImportConfirmationRequest {
  mode: 'append' | 'overwrite';
  chapters: ImportConfirmationChapterDto[];
}

export interface ImportConfirmationResultDto {
  bookId: string;
  importedCount: number;
  skippedCount: number;
  totalChapters: number;
  chapters: ChapterSummaryDto[];
}

export interface ChapterUpdatedEvent {
  bookId: string;
  chapterId: string;
  wordCount: number;
  updatedAt: string;
}

export interface ChapterCreatedEvent {
  bookId: string;
  chapterId: string;
  title: string;
  order: number;
}

export interface ChapterDeletedEvent {
  bookId: string;
  chapterId: string;
}

export interface ChapterReorderedEvent {
  bookId: string;
  newOrder: { chapterId: string; order: number }[];
}

// ─── Scenes (Phase 3) ─────────────────────────────────────────────────
export interface SceneDto {
  id: string;
  chapterId: string;
  title: string;
  order: number;
  contentSfdt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SceneSummaryDto {
  id: string;
  chapterId: string;
  title: string;
  order: number;
  updatedAt: string;
}

/** The split-scenes refusal code; must equal `SplitScenesBlockedDto.ChapterHasNotes` on the server. */
export const SPLIT_BLOCKED_CHAPTER_HAS_NOTES = 'chapterHasNotes' as const;

/**
 * 409 body of POST split-scenes: the chapter holds footnotes or endnotes that its scenes would not
 * carry, since scenes are rebuilt from the chapter's plain text. Repeat with `acceptNotesLoss` to split anyway.
 */
export interface SplitScenesBlockedDto {
  code: typeof SPLIT_BLOCKED_CHAPTER_HAS_NOTES;
  noteCount: number;
}

export interface CreateSceneDto {
  title: string;
  order?: number | null;
  contentSfdt?: string | null;
}

export interface UpdateSceneDto {
  title?: string | null;
  order?: number | null;
  contentSfdt?: string | null;
}

export interface ReorderScenesRequest {
  scenes: { sceneId: string; order: number }[];
}

// ─── Book intelligence (Phase 4 / 5) ─────────────────────────────────────

/** GET /api/books/{bookId}/profile response. */
export interface BookProfileDto {
  id: string;
  bookId: string;
  genre: string | null;
  subGenre: string | null;
  synopsis: string | null;
  targetAudience: string | null;
  literatureLevel: number | null;
  languageRegister: string | null;
  charactersJson: string | null;
  storyStructureJson: string | null;
  language: string;
  createdAt: string;
  updatedAt: string;
}

/** POST /api/books/{bookId}/profile/refresh */
export interface RefreshProfileRequest {
  language?: string | null;
}

/** POST /api/books/{bookId}/summarize */
export interface SummarizeBookRequest {
  language?: string | null;
}

// Wave 3 / w7 (Q5): `AskBookRequest` LIVED HERE, describing the body of `POST /api/books/{bookId}/ask`.
// The endpoint stays and still runs `AnalysisType.QA`; the dashboard card that was this client's only
// caller of it does not, so the shape has no writer left. See `BookService` for the same note.

/** Parsed from BookProfileDto.charactersJson (CharacterAnalysisResult). */
export interface CharacterAnalysisResult {
  characters: CharacterEntry[];
  relationships: CharacterRelationship[];
  summary?: string;
}

export interface CharacterEntry {
  name: string;
  role: string;
  description?: string;
  arc?: string;
  firstAppearanceChapter?: number;
}

export interface CharacterRelationship {
  character1: string;
  character2: string;
  relationship: string;
}

/** Parsed from BookProfileDto.storyStructureJson (StoryAnalysisResult). */
export interface StoryAnalysisResult {
  plotStructure: PlotStructure;
  pacing?: string;
  conflicts: ConflictEntry[];
  summary?: string;
}

export interface PlotStructure {
  setup?: string;
  risingAction?: string;
  climax?: string;
  fallingAction?: string;
  resolution?: string;
}

export interface ConflictEntry {
  type: string;
  description?: string;
  status?: string;
}

export interface SceneCreatedEvent {
  bookId: string;
  chapterId: string;
  sceneId: string;
  title: string;
  order: number;
}

export interface SceneUpdatedEvent {
  bookId: string;
  chapterId: string;
  sceneId: string;
  updatedAt: string;
}

export interface SceneDeletedEvent {
  bookId: string;
  chapterId: string;
  sceneId: string;
}

export interface ScenesClearedEvent {
  bookId: string;
  chapterId: string;
  clearedSceneIds: string[];
}

export interface ScenesReorderedEvent {
  bookId: string;
  chapterId: string;
  newOrder: { sceneId: string; order: number }[];
}
