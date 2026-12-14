import { BookReviewStatusDto } from '../../core/models/book-review';
import { BookSummaryStatusDto } from '../../core/models/book-summary';

/**
 * The five-stage model, and the pure derivation from real signals to stage state. This file holds no DOM
 * and no services so the derivation can be asserted directly, seeded signal by seeded signal, without a
 * TestBed.
 *
 * THE ONE RULE THIS FILE EXISTS TO ENFORCE: nothing is presented as done unless the app computed it.
 * Every state below is a function of a payload field, and where the app genuinely cannot know something
 * it says so (`unknown`) or declines to make a book-level claim at all (stage 4, see
 * {@link StageStatus.perChapter}) rather than inventing a token.
 *
 * Canonical order: Import -> Book briefs -> Developmental review -> Chapter editing passes -> Export.
 * The field-by-field contract is PAGEDRAFT_DESIGN.md section "Stage spine signals (Wave 3)".
 */

/** The five stages, as stable ids. */
export type SpineStageId = 'import' | 'briefs' | 'review' | 'chapter-passes' | 'export';

/** Canonical order. The spine renders exactly this, always, in this sequence. */
export const SPINE_STAGE_ORDER: readonly SpineStageId[] = [
  'import',
  'briefs',
  'review',
  'chapter-passes',
  'export',
] as const;

/**
 * THE ONE state vocabulary, used identically on all five stages. No synonyms, no per-stage extras.
 *
 *  - `blocked`      something NAMED is missing; the row must say what, and offer the fix when there is one
 *                   to offer. What is missing is usually an earlier stage ({@link StageStatus.blockedBy});
 *                   it can also be content that no stage produces ({@link BlockedNeed}).
 *  - `not-started`  nothing built yet. The inviting state, where a first-run user lives.
 *  - `running`      a build is in flight.
 *  - `behind`       built, but what it was built from has moved. NOT an error, and it has a magnitude
 *                   and a reason (see {@link BehindReason}).
 *  - `ready`        built and current.
 *  - `unavailable`  no surface exists for this stage in this build. Unreachable while
 *                   {@link EXPORT_SURFACE_AVAILABLE} is `true`; kept as the build-fact seam that constant
 *                   documents, for a stage without a screen or the flag flipped back.
 */
export type StageState = 'blocked' | 'not-started' | 'running' | 'behind' | 'ready' | 'unavailable';

/**
 * Why a stage is `behind`. Every value maps to a field that is on the wire, so the row can always say
 * something true. More than one can hold at once; they are reported in the order below.
 *
 *  - `chapters-changed`      briefs: `staleCount > 0`, and `staleCount` is the magnitude.
 *  - `coverage-grew`         briefs: `!summaryCoversBuiltChapters` - the rollup is narrower than the
 *                            per-chapter work behind it.
 *  - `briefs-rebuilt`        review: `staleVsBriefs` - the briefs moved under the review.
 *  - `configuration-changed` either: `builtWithDifferentModel`. Deliberately NOT named as a model or a
 *                            provider on any user-facing surface.
 */
export type BehindReason =
  | 'chapters-changed'
  | 'coverage-grew'
  | 'briefs-rebuilt'
  | 'configuration-changed';

/**
 * WHAT A BLOCKED ROW IS WAITING FOR WHEN THE ANSWER IS NOT AN EARLIER STAGE. `blocked` names what is
 * missing and offers the fix; naming a stage the author has already finished breaks that as surely as
 * naming nothing, so the missing thing gets its own vocabulary rather than borrowing the nearest stage name:
 *
 *  - `exportable-content`  chapters exist and not one of them holds anything the exporter can put in a file.
 *                          The blocker is content, not a step, and no stage in the spine produces it: it is
 *                          made by writing in a chapter, which is stage 4's row and not a whole-book build.
 *
 * EXACTLY ONE of {@link StageStatus.blockedBy} and {@link StageStatus.blockedNeed} is set on a blocked row,
 * so the row always names something.
 */
export type BlockedNeed = 'exportable-content';

/** The next action a stage row can offer. */
export type StageActionId =
  | 'open-import'
  | 'build-briefs'
  | 'build-review'
  | 'open-findings'
  | 'open-export'
  // Stage 4's way into the whole-book proofread row. It scrolls to the row, it starts nothing, and it
  // claims nothing about the stage: stage 4 stays a per-chapter picture with no book-level state.
  | 'open-book-proofread';

/**
 * One chapter, as stage 4 sees it. Stage 4 is a PER-CHAPTER picture by decision: there is no book-level
 * rollup of chapter-pass state, so a book-level tick here would be a claim the app cannot make. `running`
 * is the one thing the app CAN know book-wide, from the job registry's in-flight chapter analysis jobs.
 */
export interface ChapterPassSignal {
  chapterId: string;
  title: string;
  order: number;
  /** A chapter-scoped analysis job is in flight for this chapter right now. */
  running: boolean;
}

/**
 * Everything the spine renders from. All of it is real payload: nothing here may be synthesized by the
 * host to make a stage look further along than it is.
 *
 * `null` means NOT KNOWN YET (the request has not landed), never "empty". An empty book is
 * `chapters: []`, which is a fact; `chapters: null` is the absence of one, and the stages that depend
 * on it render `unknown` instead of guessing.
 */
export interface StageSpineSignals {
  /**
   * The book's chapters, for stage 4's per-chapter picture. Null on a surface that has no chapter list
   * (the books list, whose compact spine renders from counts alone).
   */
  chapters: ChapterPassSignal[] | null;
  /**
   * How many chapters the book has. Explicit rather than always `chapters.length`, so the books-list
   * payload's `chapterCount` can drive stage 1 on a surface that never loads a chapter list.
   * Falls back to `chapters.length` when not given.
   */
  chapterCount?: number | null;
  /** Stage 2's whole source. */
  summary: BookSummaryStatusDto | null;
  /** Stage 3's whole source. */
  review: BookReviewStatusDto | null;
  /**
   * A briefs build THIS client started and is polling. ORed with the payload's `activeBuildJobId`, which
   * is a snapshot and does not carry a build that started since the last status read: without this the
   * spine sits on `not-started` for a poll interval after the user pressed build, which reads as if the
   * press did nothing. It is a real signal (the build POST returned a job id), not a synthesized state.
   */
  summaryRunning: boolean;
  /** The same, for the developmental review build. */
  reviewRunning: boolean;
  /**
   * Whether an export SCREEN exists in this build of the client. Every host passes
   * {@link EXPORT_SURFACE_AVAILABLE}.
   *
   * It is a fact about the CLIENT BUILD, not about the book, which is why it is not a hardcoded "done":
   * with it true, stage 5 still derives its state from the chapters, like stage 1.
   */
  exportSurfaceAvailable: boolean;
  /**
   * How many of those chapters carry text. Stage 1's `ready` test, and the books-list payload's
   * `chaptersWithTextCount`. Null when not known.
   */
  chaptersWithText: number | null;
  /**
   * How many of those chapters THE EXPORTER could put in a file: the book payload's
   * `exportableChapterCount`, computed by the export service itself. Stage 5's whole `ready` test, and
   * deliberately not {@link chaptersWithText}: "has text" is `WordCount > 0`, "can be exported" is whether
   * the stored SFDT holds a renderable block, plus the scene rule, and a book imported but never opened in
   * the editor has the first and not the second.
   *
   * NULL ON EVERY SURFACE THAT DOES NOT LOAD THE BOOK PAYLOAD, which is the books list: the count cannot be
   * expressed in SQL, and computing it per row would read the whole manuscript. Stage 5 reads `unknown`
   * there. Never coalesced to zero: that would turn "not known here" into "nothing can be exported".
   */
  chaptersExportable: number | null;
}

/**
 * WHETHER THIS BUILD OF THE CLIENT HAS AN EXPORT SCREEN (`/books/:bookId/export`). A CONSTANT rather than a
 * literal repeated per host: five surfaces mount a spine (the books-list dashboard, the book dashboard, the
 * editor, the import page and the export page), and five copies of a boolean is how one of them keeps
 * saying "no export screen" after the screen ships.
 *
 * It stays a signal because it is a build fact: the seam that lets a spec render stage 5 without a screen
 * would let a deployment ship without one. It may never become a per-book claim.
 */
export const EXPORT_SURFACE_AVAILABLE = true;

/**
 * Signals with NOTHING known. The starting value for every host: each stage renders `unknown` (or, for the
 * two that need no signal, its honest constant) rather than a guess.
 *
 * Shared rather than re-declared per host: a per-host copy of this literal is how one host seeds
 * `chaptersWithText: 0` instead of `null` and turns "not known yet" into "no text".
 */
export function emptyStageSpineSignals(): StageSpineSignals {
  return {
    chapters: null,
    chapterCount: null,
    chaptersWithText: null,
    chaptersExportable: null,
    summary: null,
    review: null,
    summaryRunning: false,
    reviewRunning: false,
    exportSurfaceAvailable: EXPORT_SURFACE_AVAILABLE,
  };
}

/** The derived, language-free status of one stage. Copy is resolved separately, per book language. */
export interface StageStatus {
  id: SpineStageId;
  /**
   * The stage's state, or `null` when the app makes NO book-level claim. Two different reasons for a
   * null, distinguished by the two flags below and never conflated:
   *   - {@link unknown} true:    the signals have not arrived. Renders as loading, never as a state.
   *   - {@link perChapter} true: stage 4 in its steady state. There IS no book-level answer and the app
   *                              may not invent one; the row renders the per-chapter breakdown instead.
   * `perChapter` is also true while stage 4 is `running`, so the flag alone never means a null state.
   */
  state: StageState | null;
  /** The signals this stage needs have not landed yet. */
  unknown: boolean;
  /** Stage 4's chapter list is the content: in its steady state (null `state`) and while `running`. */
  perChapter: boolean;
  /**
   * When `blocked` ON AN EARLIER STAGE, the stage that must happen first. Null when the row is blocked on
   * something that is not a stage, which is {@link blockedNeed} below - and exactly one of the two is set
   * whenever `state` is `blocked`, so a blocked row still always names what is missing.
   */
  blockedBy: SpineStageId | null;
  /**
   * When `blocked` on something that is NOT a stage, what that is. See {@link BlockedNeed}.
   */
  blockedNeed: BlockedNeed | null;
  /** When `behind`, every reason that holds, in report order. Empty otherwise. */
  behindReasons: BehindReason[];
  /** When `behind` for `chapters-changed`, how many chapters moved. Null when there is no magnitude. */
  behindMagnitude: number | null;
  /** The next action this row offers, or null when there is nothing honest to offer. */
  action: StageActionId | null;
  /**
   * Stages 1 and 5: how many chapters exist, and how many carry text. Null when NOT KNOWN, which readers
   * must keep distinct from zero - the copy layer renders a sentence off these and an absent fact may not
   * become the positive claim "none of them has any text".
   *
   * Stage 4 also carries {@link chapterCount} for its own gate; only 1 and 5 read a second number, and
   * they read DIFFERENT second numbers - stage 1 {@link chaptersWithText}, stage 5
   * {@link chaptersExportable}.
   */
  chapterCount: number | null;
  chaptersWithText: number | null;
  /**
   * Stage 5 only: how many chapters the exporter could put in a file
   * ({@link StageSpineSignals.chaptersExportable}). Null when not known, under the same rule as the pair
   * above - the copy layer renders a sentence off it and an absent fact may not become "nothing can be
   * exported".
   */
  chaptersExportable: number | null;
  /** Stage 3 only: working-through progress, straight off the status payload. Null when no review. */
  findingTotal: number | null;
  findingResolved: number | null;
  findingOpen: number | null;
  /** Stage 4 only: the chapters, in order. Null when not known, [] for a book with no chapters. */
  chapters: ChapterPassSignal[] | null;
}

/**
 * Derive all five stages from the signals. Pure: same input, same output, no clock, no service.
 *
 * Read the per-stage comments as the contract; each names the exact field it reads.
 */
export function deriveStageSpine(signals: StageSpineSignals): StageStatus[] {
  const chapters = signals.chapters;
  const chapterCount = signals.chapterCount ?? (chapters ? chapters.length : null);
  const chaptersWithText = signals.chaptersWithText;

  const inputs = buildInputsFor(chapterCount, chaptersWithText);

  return [
    deriveImport(chapterCount, chaptersWithText),
    deriveBriefs(signals.summary, inputs, signals.summaryRunning),
    deriveReview(signals.review, inputs, signals.reviewRunning),
    deriveChapterPasses(chapters, chapterCount, inputs),
    // Stage 5 gets its OWN inputs, off its own count. It is the one stage whose claim belongs to the
    // exporter rather than to the whole-book builders, and `inputs` is the builders' precondition.
    deriveExport(
      signals.exportSurfaceAvailable,
      chapterCount,
      signals.chaptersExportable,
      buildInputsFor(chapterCount, signals.chaptersExportable),
    ),
  ];
}

/**
 * WHAT A WHOLE-BOOK BUILD HAS TO READ, from the only two counts that answer it.
 *
 *   'unknown'     - one of the two counts has not landed. Nothing may be refused on an absent fact.
 *   'no-chapters' - the book has no chapter rows at all.
 *   'no-text'     - rows exist and not one of them carries a word.
 *   'has-text'    - at least one chapter carries text, so a build has something to read.
 *
 * The second count is the CALLER's: the whole-book builds pass `chaptersWithText`, stage 5 passes
 * `chaptersExportable`, because the exporter's precondition is "is there a renderable document" (see
 * {@link deriveExport}). One function, not a comparison spelled per caller, so the spine's stages and the
 * dashboard's build rows give one answer on one screen.
 *
 * `no-text` IS REFUSED, NOT WARNED ABOUT: the server answers it as a total no-op. Both per-chapter builders
 * short-circuit on empty text before any model call (`ChapterBriefService.LoadOrBuildChapterBriefAsync`,
 * `AnalysisContextService.LoadOrBuildChapterStyleProfileAsync`) and the briefs rollup persists nothing, so a
 * permitted build would run a progress bar and leave the row where it started. The prerequisite is walkable
 * (write in a chapter, or import a manuscript), so `blocked` keeps both halves of its contract.
 *
 * THE ORDER OF THE NULL CHECKS IS LOAD-BEARING: with no rows there is no text question, and
 * `chaptersWithText === null` is its own answer, never coalesced to zero.
 */
export type BuildInputs = 'unknown' | 'no-chapters' | 'no-text' | 'has-text';

export function buildInputsFor(chapterCount: number | null, chaptersWithText: number | null): BuildInputs {
  if (chapterCount === null) return 'unknown';
  if (chapterCount === 0) return 'no-chapters';
  if (chaptersWithText === null) return 'unknown';
  if (chaptersWithText === 0) return 'no-text';
  return 'has-text';
}

/**
 * True when {@link buildInputsFor} says a whole-book build has nothing to read. The one predicate the
 * dashboard's build rows disable on, so their answer and the spine's cannot drift apart.
 */
export function buildIsRefused(inputs: BuildInputs): boolean {
  return inputs === 'no-chapters' || inputs === 'no-text';
}

/** The one blocked answer for a stage whose inputs are missing: name Import, and offer it. */
function blockedByImport(base: StageStatus): StageStatus {
  base.state = 'blocked';
  base.blockedBy = 'import';
  base.action = 'open-import';
  return base;
}

/**
 * THE OTHER BLOCKED ANSWER: the row is waiting on CONTENT, not on a step. It names {@link BlockedNeed}
 * `exportable-content` and offers NO action.
 *
 * Not {@link blockedByImport}: on a book with imported chapters Import is DONE, and naming it would tell the
 * author to redo finished work beside a stage 1 that reads `ready`.
 *
 * No action rather than a new one: what is missing is made by writing in a chapter, and every
 * {@link StageActionId} is a whole-book move the host routes in an explicit switch
 * (`book-dashboard.component.ts`'s `onSpineAction`) with no exhaustiveness assertion, so an id it missed
 * would render a button that silently does nothing. The walkable door is already on the spine: stage 4's
 * chapter list, which {@link deriveChapterPasses} keeps walkable on this book. "Absent rather than disabled
 * when there is nothing honest to offer" is the template's rule.
 */
function blockedOnExportableContent(base: StageStatus): StageStatus {
  base.state = 'blocked';
  base.blockedNeed = 'exportable-content';
  base.action = null;
  return base;
}

/**
 * Stage 1, Import. From the chapter list (inside a book) or `chapterCount` / `chaptersWithTextCount`
 * (on the books list) - the same two numbers either way.
 *
 *   chapterCount === null     -> unknown. The list has not landed.
 *   chapterCount === 0        -> not-started, and the action is to import. No text is possible with no
 *                                rows, so this answer needs no second number.
 *   chaptersWithText === null -> unknown. Rows exist and whether any of them carries text is NOT KNOWN.
 *   chaptersWithText > 0      -> ready.
 *   chapters but no text yet  -> not-started, with a DIFFERENT sentence: something exists, nothing usable.
 *
 * The null branch is its own case, never `(chaptersWithText ?? 0) > 0`: that would read an ABSENT fact as
 * "zero chapters carry text" and render "none of them has any text yet" from a payload that said nothing
 * ({@link StageSpineSignals}: null means NOT KNOWN YET, never empty).
 *
 * There is deliberately NO `running`. Import is a fire-and-forget POST pair with no persisted job, so
 * there is nothing to report and none may be invented.
 */
function deriveImport(chapterCount: number | null, chaptersWithText: number | null): StageStatus {
  const base = emptyStatus('import');
  base.chapterCount = chapterCount;
  base.chaptersWithText = chaptersWithText;
  // The same four answers every other stage gates on, read from {@link buildInputsFor}. Stage 1 is where
  // the two counts MEAN something to the author, so it renders them rather than refusing: `no-chapters` and
  // `no-text` are both "the manuscript is not in yet", told apart by `importDetail`'s two sentences.
  switch (buildInputsFor(chapterCount, chaptersWithText)) {
    case 'unknown':
      base.unknown = true;
      return base;
    case 'has-text':
      base.state = 'ready';
      return base;
    default:
      base.state = 'not-started';
      base.action = 'open-import';
      return base;
  }
}

/**
 * Stage 2, Book briefs. From `BookSummaryStatusDto`.
 *
 *   no chapters              -> blocked by Import. A build here would have nothing to read, and saying so
 *                               is more useful than the payload's literal `not-started`.
 *   a build is running       -> running. A live job outranks the refusal below: a build started before the
 *                               chapters were emptied keeps reporting running until it finishes.
 *   no chapter carries text  -> blocked by Import, on the shared predicate ({@link buildInputsFor}): the
 *                               server answers that build as a total no-op, the dashboard's briefs row
 *                               refuses it, and Import is the prerequisite walkable from here.
 *   !hasSummary              -> not-started.
 *   ready                    -> ready.
 *   hasSummary && !ready     -> behind, with magnitude `staleCount` and every reason that holds.
 *
 * `behind` is not an error: the user edited their book, which is the point of the product, and a derived
 * artifact lags.
 */
function deriveBriefs(
  summary: BookSummaryStatusDto | null,
  inputs: BuildInputs,
  clientRunning: boolean,
): StageStatus {
  const base = emptyStatus('briefs');
  if (inputs === 'no-chapters') return blockedByImport(base);
  if (clientRunning) {
    base.state = 'running';
    return base;
  }
  // Ahead of the `no-text` refusal so a live server-side job outranks it; with no payload this falls through.
  if (summary?.activeBuildJobId) {
    base.state = 'running';
    return base;
  }
  // Knowable without the status payload: it is a fact about the chapters, not about the briefs.
  if (inputs === 'no-text') return blockedByImport(base);
  if (!summary) {
    base.unknown = true;
    return base;
  }
  if (!summary.hasSummary) {
    base.state = 'not-started';
    base.action = 'build-briefs';
    return base;
  }
  if (summary.ready) {
    base.state = 'ready';
    base.action = 'build-briefs';
    return base;
  }
  base.state = 'behind';
  base.action = 'build-briefs';
  base.behindReasons = behindReasonsForBriefs(summary);
  base.behindMagnitude = summary.staleCount > 0 ? summary.staleCount : null;
  return base;
}

/**
 * The reasons a built summary is not `ready`, in report order. All three are inputs to the server's own
 * `ready`, so at least one holds whenever `hasSummary && !ready` - but the list is allowed to come back
 * empty rather than fabricating a reason, and the copy layer has a truthful fallback for that case.
 */
function behindReasonsForBriefs(summary: BookSummaryStatusDto): BehindReason[] {
  const reasons: BehindReason[] = [];
  if (summary.staleCount > 0) reasons.push('chapters-changed');
  if (!summary.summaryCoversBuiltChapters) reasons.push('coverage-grew');
  if (summary.builtWithDifferentModel) reasons.push('configuration-changed');
  return reasons;
}

/**
 * Stage 3, Developmental review. From `BookReviewStatusDto`.
 *
 *   no chapters              -> blocked by IMPORT, offering the import. See the walkability rule below.
 *   activeBuildJobId != null -> running.
 *   no chapter carries text  -> blocked by IMPORT too, on the shared predicate ({@link buildInputsFor}): the
 *                               briefs this stage needs cannot be built from empty chapters either.
 *   !hasBriefs               -> blocked BY THE BOOK BRIEFS, and the row offers building them. The product's
 *                               one hard prerequisite: a review build with no briefs spends zero model calls
 *                               and comes back `briefsMissing`.
 *   !hasReview               -> not-started.
 *   !ready                   -> behind, naming `staleVsBriefs` / `builtWithDifferentModel` as the reason(s).
 *   ready                    -> ready. TRUSTS `review.ready` and never re-derives it from the booleans
 *                               above, as `deriveBriefs` trusts `summary.ready`; the API's
 *                               `BookReviewStatusDto` doc says the client does exactly this.
 *
 * THE WALKABILITY RULE FOR `blocked`: name the prerequisite AND offer a fix the user can actually walk.
 * With no chapters (or no text) the briefs row is itself blocked by Import, so naming the briefs would offer
 * a second, contradictory action that lands on a row that cannot build. This stage names Import instead,
 * and names the briefs once they are the real prerequisite: chapters with text exist and `hasBriefs` is false.
 */
function deriveReview(
  review: BookReviewStatusDto | null,
  inputs: BuildInputs,
  clientRunning: boolean,
): StageStatus {
  const base = emptyStatus('review');
  if (inputs === 'no-chapters') return blockedByImport(base);
  if (clientRunning) {
    base.state = 'running';
    return base;
  }
  // From here on every branch with a payload carries the findings counts, the server-side running one
  // included.
  if (review) {
    base.findingTotal = review.findingCount;
    base.findingResolved = review.resolvedFindingCount;
    base.findingOpen = review.openFindingCount;
  }
  if (review?.activeBuildJobId) {
    base.state = 'running';
    return base;
  }
  // Knowable without the status payload: it is a fact about the chapters, not about the review.
  if (inputs === 'no-text') return blockedByImport(base);
  if (!review) {
    base.unknown = true;
    return base;
  }
  if (!review.hasBriefs) {
    base.state = 'blocked';
    base.blockedBy = 'briefs';
    base.action = 'build-briefs';
    return base;
  }
  if (!review.hasReview) {
    base.state = 'not-started';
    base.action = 'build-review';
    return base;
  }
  // Trust the server's `ready` (`BookReviewStatus.IsReady`: `hasBriefs && hasReview &&
  // !builtWithDifferentModel && !staleVsBriefs`); never re-derive it. `staleVsBriefs` /
  // `builtWithDifferentModel` below only NAME why a not-ready review is behind, never decide ready vs. not.
  if (!review.ready) {
    base.state = 'behind';
    base.action = 'build-review';
    if (review.staleVsBriefs) base.behindReasons.push('briefs-rebuilt');
    if (review.builtWithDifferentModel) base.behindReasons.push('configuration-changed');
    return base;
  }
  base.state = 'ready';
  base.action = 'open-findings';
  return base;
}

/**
 * Stage 4, Chapter editing passes. THE STAGE THAT DOES NOT MAKE A BOOK-LEVEL CLAIM.
 *
 *   no chapters   -> blocked by Import (gated on stage 1 only, never on 2 or 3).
 *   any chapter running -> running, and the breakdown says which chapters.
 *   otherwise     -> NO STATE. `perChapter` is set and the row renders the chapter list as an entry
 *                    point. There is no book-level rollup of chapter-pass state, so `not-started` and
 *                    `ready` are both unknowable here and both would be a claim the app cannot make.
 *
 * It does NOT take the `no-text` refusal stages 2, 3 and 5 take: it offers no build, and its chapter list
 * is the way INTO the chapters, which is where the author fixes what blocks the other stages. Refusing it
 * would remove the only walkable door on the screen. A null state with `perChapter` asserts nothing.
 */
function deriveChapterPasses(
  chapters: ChapterPassSignal[] | null,
  chapterCount: number | null,
  inputs: BuildInputs,
): StageStatus {
  const base = emptyStatus('chapter-passes');
  base.chapters = chapters;
  base.chapterCount = chapterCount;
  if (chapterCount === 0) {
    base.state = 'blocked';
    base.blockedBy = 'import';
    base.action = 'open-import';
    return base;
  }
  if (chapters === null) {
    base.unknown = true;
    return base;
  }
  // The whole-book proofread row does this stage's work for every chapter at once. The action only scrolls
  // to it, and only where that row CAN run: on a book with no text the row refuses, and an action the
  // neighbouring row refuses is not walkable. Offered while running too: that row follows and stops the run.
  base.action = buildIsRefused(inputs) ? null : 'open-book-proofread';
  if (chapters.some(c => c.running)) {
    base.state = 'running';
    base.perChapter = true;
    return base;
  }
  base.perChapter = true;
  return base;
}

/**
 * Stage 5, Export. Gated on stage 1's chapter count and the exporter's own count, and independent of 2, 3
 * and 4: it consumes nothing they make.
 *
 *   no export screen in this build -> unavailable ({@link EXPORT_SURFACE_AVAILABLE}).
 *   chapterCount unknown           -> unknown.
 *   no chapters                    -> blocked by Import: the server's own 409 (`noChapters`), said before
 *                                     the click.
 *   chaptersExportable unknown     -> unknown; `ready` would be a guess. Permanent on the books list, which
 *                                     does not carry the count ({@link StageSpineSignals.chaptersExportable}).
 *   chapters, none exportable      -> blocked ON CONTENT, not on a stage ({@link blockedOnExportableContent}),
 *                                     with NO action: the server's second 409 (`nothingWritten`).
 *   otherwise                      -> ready, and the action opens the export screen. `ready` means only that
 *                                     there is something to download, never that the author is finished.
 *
 * It reads the EXPORTER's count, not stage 1's `chaptersWithText`: `WordCount > 0` and "the stored SFDT
 * holds a renderable block" differ on a book imported and not yet opened in the editor, and this stage's
 * all-or-nothing claim must agree with the export endpoint. `BookDetailDto.exportableChapterCount` comes
 * from `BookExportService.CountExportableChaptersAsync`, which calls the rule the endpoints use
 * (`RenderableUnitsOf`), not their helper `ResolveUnitsFor`. `BookExportServiceTests.cs` holds the two
 * together, not construction: a filter added inside `ResolveUnitsFor`, or a conversion failure that leaves
 * an export with zero buffers, would reopen the drift silently.
 *
 * `blocked` rather than `not-started`: nothing about export is ever the user's own unstarted work.
 */
function deriveExport(
  surfaceAvailable: boolean,
  chapterCount: number | null,
  chaptersExportable: number | null,
  inputs: BuildInputs,
): StageStatus {
  const base = emptyStatus('export');
  base.chapterCount = chapterCount;
  base.chaptersExportable = chaptersExportable;
  if (!surfaceAvailable) {
    base.state = 'unavailable';
    return base;
  }
  // `no-chapters` and `no-text` are the server's two 409 answers (`noChapters`, `nothingWritten`), and they
  // get TWO DIFFERENT blocked answers.
  switch (inputs) {
    case 'unknown':
      base.unknown = true;
      return base;
    case 'no-chapters':
      return blockedByImport(base);
    case 'no-text':
      return blockedOnExportableContent(base);
    default:
      base.state = 'ready';
      base.action = 'open-export';
      return base;
  }
}

/** A status with nothing claimed. Every derivation starts here and only sets what it can prove. */
function emptyStatus(id: SpineStageId): StageStatus {
  return {
    id,
    state: null,
    unknown: false,
    perChapter: false,
    blockedBy: null,
    blockedNeed: null,
    behindReasons: [],
    behindMagnitude: null,
    action: null,
    chapterCount: null,
    chaptersWithText: null,
    chaptersExportable: null,
    findingTotal: null,
    findingResolved: null,
    findingOpen: null,
    chapters: null,
  };
}

/**
 * The stage whose row opens expanded, so the user always sees one self-explaining row without clicking:
 * the FIRST stage in canonical order that wants something from them. `ready`, `unavailable` and the
 * per-chapter stage want nothing; a running stage wins positionally (`running` is in `wants`).
 *
 * With none, the focus is the first stage still `unknown`, never a settled one: {@link compactSummaryLine}
 * prefixes the focus stage with "Next", and a `ready` stage must never be named as next. On first paint
 * every stage is unknown, so that is stage 1; on a compact surface that settles only some stages it moves
 * past them, and compact renders it with `COMPACT_UNKNOWN_LABEL` ("not known here").
 *
 * Only when every stage is GENUINELY SETTLED does the focus fall to stage 4, where the ongoing work lives
 * once the book-level builds are current. It is a default, not a claim: stage 4 still shows no tick.
 * Taking that default before the signals land would open stage 4 on first paint and then jump.
 */
export function focusStageId(statuses: StageStatus[]): SpineStageId {
  const wants: ReadonlySet<StageState> = new Set<StageState>([
    'blocked',
    'not-started',
    'running',
    'behind',
  ]);
  const found = statuses.find(s => s.state !== null && wants.has(s.state));
  if (found) return found.id;
  const firstUnknown = statuses.find(s => s.unknown);
  return firstUnknown ? firstUnknown.id : 'chapter-passes';
}
