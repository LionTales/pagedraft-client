/**
 * Cross-app contract: the whole-book review DTOs. Wire fields mirror the backend record types in
 * AnalysisJobDtos.cs (camelCase JSON), except the client-only types and fields marked below. Do not
 * rename without the BE.
 */

/** Editorial dimensions the review fans out over. */
export type Dimension = 'plot' | 'character' | 'pacing' | 'tone' | 'theme' | 'continuity';

/** Overall verdict for a finding. */
export type Verdict = 'keep' | 'improve' | 'cut';

/** 1 (minor) | 2 (moderate) | 3 (major). */
export type Severity = 1 | 2 | 3;

/** Workflow status of a finding (user-settable). */
export type FindingStatus = 'open' | 'acknowledged' | 'dismissed' | 'done';

/** Holistic quality label per dimension. */
export type DimensionScoreLabel = 'weak' | 'mixed' | 'strong';

/**
 * One piece of textual evidence supporting a finding.
 * Mirrors FindingEvidenceDto (camelCase): chapterId, chapterOrder, excerpt.
 */
export interface FindingEvidence {
  chapterId: string | null;
  chapterOrder: number;
  excerpt: string;
}

/**
 * Chapter reference used to anchor a finding for navigation.
 * Mirrors FindingChapterAnchorDto (camelCase): chapterId, order, title.
 */
export interface ChapterAnchor {
  chapterId: string;
  order: number;
  title: string;
}

/**
 * CLIENT-ONLY, NOT A WIRE DTO. A ChapterAnchor carrying the best-effort intra-chapter navigation hints
 * the findings ledger can supply when the reader clicks an anchor chip. It extends ChapterAnchor so a
 * surface that emits a bare anchor stays assignable. Both extra fields are optional hints: a missing,
 * stale or unmatched excerpt silently lands the reader at the top of the chapter.
 */
export interface FindingNavigationTarget extends ChapterAnchor {
  /** The finding's own evidence excerpt for THIS chapter, when it carries one. */
  excerpt?: string;
  /** The finding whose anchor was clicked, so the host can keep the ledger row in sync. */
  findingId?: string;
}

/**
 * A single persisted whole-book finding as returned by GET .../review/findings. Mirrors BookFindingDto
 * (camelCase). bookId and language are on the container BookReviewFindingsDto, not per finding.
 * Carries no builtWithModel: which model produced a finding is internal IP and stays server-side.
 */
export interface BookFinding {
  id: string;
  dimension: Dimension;
  verdict: Verdict;
  severity: Severity;
  rationale: string;
  evidence: FindingEvidence[];
  chapterAnchors: ChapterAnchor[];
  suggestedAction: string | null;
  status: FindingStatus;
  createdAt: string;
  updatedAt: string;
}

/**
 * Per-dimension rollup score for the FE.
 * Mirrors BookReviewDimensionScoreDto (camelCase): dimension, score, keepCount, improveCount, cutCount.
 */
export interface DimensionScore {
  dimension: Dimension;
  score: DimensionScoreLabel;
  keepCount: number;
  improveCount: number;
  cutCount: number;
}

/**
 * Response for GET .../review/findings — findings + per-dimension rollup scores.
 * Mirrors BookReviewFindingsDto (camelCase): bookId, language, findings, scores.
 */
export interface BookReviewFindingsDto {
  bookId: string;
  language: string;
  findings: BookFinding[];
  scores: DimensionScore[];
}

/**
 * Response for GET .../review/status: coverage and freshness of the cached whole-book review.
 * Mirrors BookReviewStatusDto (camelCase).
 *
 * Status state machine (derived from these fields):
 *   NOT BUILT      = !hasReview
 *   BRIEFS MISSING = !hasBriefs
 *   BUILDING       = activeBuildJobId is non-null (in-flight job; attach for progress)
 *   READY          = ready === true
 *   STALE          = hasReview && (staleVsBriefs || builtWithDifferentModel)
 *
 * windowCount / ranSynthesis / ranContinuityReduce / failedWindows are build-time shape and not
 * persisted: this probe always reports 0/false. The live shape arrives on the review progress terminal
 * (AnalysisProgressDto.bookReviewWindowCount and its siblings), which the status row captures so it
 * survives the post-build refresh. Render them only when > 0 / true, never "0 windows".
 */
export interface BookReviewStatusDto {
  bookId: string;
  language: string;
  /** True when at least one BookFinding row exists for (bookId, language). */
  hasReview: boolean;
  /** Total persisted findings for (bookId, language). */
  findingCount: number;
  /**
   * Findings still at status `open`. NOT derivable from `findingCount - resolvedFindingCount`:
   * `acknowledged` is a third bucket counted by neither field. Both counts follow the server's
   * `FindingStatusPartition`, the same partition the findings ledger renders. Render only what these
   * fields say.
   */
  openFindingCount: number;
  /** Findings at status `dismissed` or `done`, i.e. worked through. */
  resolvedFindingCount: number;
  /** UTC ISO timestamp of the last review build, or null if never built. */
  lastUpdatedAt: string | null;
  /**
   * True when a review exists but was built with a DIFFERENT model than the active one: surface a distinct
   * "refresh" warning. The only cross-model signal on the wire; model names are internal IP and stay
   * server-side.
   */
  builtWithDifferentModel: boolean;
  /**
   * True when the review is STALE vs the briefs: the book summary was (re)built more recently
   * than the newest finding, so the review reflects an older view of the book.
   */
  staleVsBriefs: boolean;
  /**
   * True when the book has usable structured briefs to review at all (BookBrief or ChapterBriefs).
   * When false, prompt the user to build the book summary first.
   */
  hasBriefs: boolean;
  /**
   * JobId of an in-progress review build for (bookId, language); null when none.
   * Attach to this job for live progress rather than starting a new build.
   */
  activeBuildJobId: string | null;
  /**
   * True when the review is complete and fresh: hasBriefs && hasReview && !builtWithDifferentModel &&
   * !staleVsBriefs. Requires hasBriefs so `ready` is never true while the briefs are gone, a state where a
   * build reports BriefsMissing rather than no-op.
   */
  ready: boolean;
  /**
   * Chapters included in the review (persisted). Render as "Reviewed N/chaptersTotal chapters" in the
   * READY state.
   */
  chaptersReviewed: number;
  /** Total chapters in the book at review-build time (persisted). */
  chaptersTotal: number;
  /** Multi-chapter windows of a windowed build. Not persisted: this probe reports 0. Render only when > 0. */
  windowCount: number;
  /**
   * True when the build ran a synthesis pass over all window outputs. Not persisted: this probe reports
   * false. The continuity-pass detail keys on ranContinuityReduce, not on this.
   */
  ranSynthesis: boolean;
  /** True when the build ran a continuity-reduce pass over windowed findings. Not persisted: reports false. */
  ranContinuityReduce: boolean;
  /** Windows that failed in a windowed build. Not persisted: reports 0. Render the PARTIAL warning only when > 0. */
  failedWindows: number;
}

/**
 * Response for POST .../review: an async build started, or a no-op or briefs-missing answer.
 * Mirrors StartBookReviewBuildResponse (camelCase): jobId, language, noOp, ready, briefsMissing,
 * findingCount, message.
 */
export interface StartBookReviewBuildResponse {
  /** Build job id to poll for progress; null when noOp or briefsMissing (no build started). */
  jobId: string | null;
  language: string;
  /** True when nothing needed (re)building: the review was already fresh. */
  noOp: boolean;
  /** True when the build (or no-op) ended with a usable cached review. */
  ready: boolean;
  /**
   * True when the build could NOT run because the book has no usable structured briefs yet.
   * NO model calls were spent; prompt the user to build the book summary first.
   */
  briefsMissing: boolean;
  /** Current persisted finding count for (bookId, language). */
  findingCount: number;
  message: string;
  // Coverage-provenance fields: optional because the backend record carries none of them, so they never
  // arrive on this response. Meanings as on BookReviewStatusDto.
  chaptersReviewed?: number;
  chaptersTotal?: number;
  windowCount?: number;
  ranSynthesis?: boolean;
  ranContinuityReduce?: boolean;
  failedWindows?: number;
}
