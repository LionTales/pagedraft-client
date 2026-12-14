/**
 * Wire types for the grounded product assistant (`POST /api/product-chat`).
 *
 * These mirror the server's `ProductChatRequest` / `ProductChatResponseDto`. Everything is camelCase
 * and nothing is an enum: the API registers no `JsonStringEnumConverter`, so an enum would arrive as an
 * integer. The closed-string unions (`ChatLanguage`, `ChatRole`) are TypeScript-side narrowing over a
 * wire string; {@link ProductChatResponseDto.faultReason} is deliberately NOT narrowed.
 *
 * The conversation id ({@link ProductChatRequest.conversationId}, and the three id fields on the
 * response) is a THREADING KEY AND NOTHING ELSE: the server never composes a prompt from the stored
 * transcript, the client stays the sender of the history window, and the id only says where to WRITE.
 * There is no token, quota or customization field (quota needs a metering backend that does not
 * exist): do not add a field here "for later".
 */

/** The two languages the assistant answers in. Server-decided, never re-detected on the client. */
export type ChatLanguage = 'he' | 'en';

/** Who said a turn. The server treats any unrecognized role as the user's; we only ever send these. */
export type ChatRole = 'user' | 'assistant';

/** One prior turn of the transcript, as sent back to the server for continuity. */
export interface ProductChatTurnDto {
  role: ChatRole;
  content: string;
}

/**
 * Request body.
 *
 * `history` is the CLIENT-held transcript: the server composes no prompt from stored conversations,
 * so continuity is per request. The server forwards only its own last-N window and truncates each turn,
 * so the client must not assume every turn it sends is read.
 *
 * `language` is a HINT only. The server detects the answer language from the question's own script
 * and consults this field solely when the question contains no letters at all (a bare "?" or a
 * number). A mislabelled locale therefore cannot get a Hebrew question answered in English.
 */
export interface ProductChatRequest {
  question: string;
  history: ProductChatTurnDto[];
  language: ChatLanguage;

  /**
   * The book the author is CURRENTLY inside, or omitted when the drawer is open outside any book.
   *
   * Present: the assistant may answer from THAT book's artifacts. Absent: guides only. The privacy
   * fence is the SHAPE: a single id from the client's current route, never a list or a "books I have
   * access to" set, so cross-book answers stay a decision rather than an accident. Optional rather than
   * nullable: the server's `BookId` is a `Guid?` with a null default, so absent and `null` are the
   * same request, and omitting it keeps a book-less body byte-identical to the gate-measured one.
   */
  bookId?: string;

  /**
   * The chapter the author has OPEN on screen, or `null` when none is.
   *
   * Whenever {@link bookId} is sent, this and {@link ambientChapterOrder} are sent too, as a written
   * `null` when no chapter is open, never omitted: "open on the book dashboard" and "this client is too
   * old to say" must not be the same request. `ProductChatService` sets both in one place so they cannot
   * diverge. Outside a book all three are absent, keeping that body byte-identical to the gate-measured
   * book-less request. So `?:` is about the no-book shape; the in-book "always present" rule is pinned by
   * `product-chat.service.spec.ts` against the emitted keys.
   */
  ambientChapterId?: string | null;

  /**
   * The 0-based `Chapter.Order` of the same chapter. Sent alongside {@link ambientChapterId} under the
   * identical rule, and used by the server only as a FALLBACK: it looks the id up against freshly-read
   * chapter rows and uses that row's current order, because the client's order is a snapshot a reorder
   * can invalidate while the id is durable.
   */
  ambientChapterOrder?: number | null;

  /**
   * The persisted conversation this question continues, or OMITTED to start one.
   *
   * Omitted rather than null, on the rule {@link bookId} follows: the server treats absent and null
   * identically, and a body without the property stays byte-identical to the measured request. The
   * server returns the id it created, which the client adopts and threads from the second question on.
   * An id that does not resolve is not an error: a new conversation is started and its id returned.
   */
  conversationId?: string;
}

/**
 * The chapter an ask is scoped to: the open one, or the one an author picked from a clarify chip.
 *
 * A pair rather than a bare id, because the two answer different questions on the server (the id is
 * authoritative for IDENTITY, the order is the fallback for RESOLUTION), and keeping them together is
 * what stops a caller sending one without the other.
 */
export interface AmbientChapterKey {
  id: string;
  /** 0-BASED, exactly as `Chapter.Order` and the citation refs carry it. */
  order: number;
}

/**
 * Response body. Always 200 once the question is non-blank, INCLUDING every fail-safe.
 *
 * `isGrounded` is the branch the whole surface turns on: `true` is an answer, `false` a refusal that
 * must render as an honest failure, never as something the assistant said (an ungrounded guess shown
 * as an answer is worse than no bot, because the author acts on it).
 *
 * `guideIds` are language-neutral frontmatter ids (`export`, `faq`, `workflow-overview` ...): an en/he
 * pair shares one id. Empty on a fail-safe.
 *
 * `faultReason` is null exactly when `isGrounded` is true. A plain `string`, not the
 * {@link ProductChatFaultReason} union, ON PURPOSE: a server that adds a code must degrade to the
 * generic message rather than fall off a `never` branch. Narrow it with {@link isKnownFaultReason}.
 */
export interface ProductChatResponseDto {
  answer: string;
  guideIds: string[];
  language: ChatLanguage;
  isGrounded: boolean;
  faultReason: string | null;

  /**
   * The BOOK-artifact references the answer cited, the sibling of {@link guideIds} with the same safety
   * property: the server puts a ref here only when the prompt carried that artifact AFTER the budget
   * trim, so a chip can never point at grounding the model never saw.
   *
   * Flat slugs, `<type>` or `<type>:<key>` (see {@link parseArtifactRef}). Always empty or absent when
   * the request carried no `bookId`. Optional because an older server omits it; `res.artifactRefs ?? []`
   * is the reading rule.
   */
  artifactRefs?: string[] | null;

  /**
   * Non-null when the BOOK half of a book-scoped turn could not be fully retrieved, one of the
   * {@link BookChatFaultReason} codes.
   *
   * Separate from {@link faultReason} (still null exactly when {@link isGrounded} is true), because the
   * two halves fail independently: `isGrounded: true` with a `bookFaultReason` means the answer stands
   * but the book half came back thinner than usual, and the surface says so without dressing it as a
   * failure. When the book half failed COMPLETELY the server refuses instead: `isGrounded` is false and
   * `faultReason` carries the same code.
   */
  bookFaultReason?: string | null;

  /**
   * True when the question was about a chapter and NO chapter resolved (neither an explicit reference
   * nor the ambient open chapter), so the surface offers the book's chapters as one-click chips.
   *
   * Computed server-side from the selection, never from the answer's prose, so a resolved ambient
   * chapter makes it false: Show never asks "which chapter?" while one is open on screen. The server
   * also withholds it on a book with at most one chapter, and the client re-checks that when the answer
   * arrives (`clarifyFor`).
   * Optional for the same reason as {@link artifactRefs}; the reading rule is
   * `res.needsChapterClarification === true`.
   */
  needsChapterClarification?: boolean;

  /**
   * The persisted conversation this exchange was written to: the one the request named, or the one
   * created for it. The client adopts an id it did not send; that is how a first question starts
   * threading and how a stale id is replaced by the live one.
   *
   * NULL MEANS NOT EVEN THE QUESTION WAS STORED (the user-turn write faulted, or the conversation was
   * deleted under the request). When only the assistant write faulted, this and {@link userMessageId}
   * still arrive while {@link assistantMessageId} alone is null. A null is "keep going, unthreaded",
   * never a failure of the answer: an answer the author can read beats a 500 over bookkeeping.
   */
  conversationId?: string | null;

  /** The stored id of the question turn, null exactly when {@link conversationId} is. Not rendered. */
  userMessageId?: string | null;

  /**
   * The stored id of the answer turn, null when the ANSWER was not stored - which can happen while the
   * question's own ids still arrive (see {@link conversationId}). Present on FAIL-SAFE answers too: a
   * failed exchange is persisted flagged rather than dropped, because a thumbs-down on a failure is
   * signal and not noise.
   */
  assistantMessageId?: string | null;
}

/**
 * The fault codes the server documents today. Each one gets its OWN user-facing sentence: collapsing
 * them into a single "something went wrong" would hide the difference between "the guides are
 * unreachable" (retry later, nothing is wrong with the question) and "the model returned nothing"
 * (the guides were found, so the corpus is fine), which is exactly the information the author needs
 * to know whether to try again.
 */
export type ProductChatFaultReason =
  | 'guides-unavailable'
  | 'guides-empty'
  | 'model-unavailable'
  | 'empty-answer';

const KNOWN_FAULT_REASONS: readonly string[] = [
  'guides-unavailable',
  'guides-empty',
  'model-unavailable',
  'empty-answer',
];

/** Whether a wire `faultReason` is one this client has a specific sentence for. */
export function isKnownFaultReason(reason: string | null | undefined): reason is ProductChatFaultReason {
  return !!reason && KNOWN_FAULT_REASONS.includes(reason);
}

/**
 * The BOOK-half fault codes the server documents (`BookChatFaults`).
 *
 * These live in their own union rather than being folded into {@link ProductChatFaultReason} because
 * they answer a different question. A phase-A code says the assistant could not answer AT ALL; most of
 * these say one SOURCE of the book half was unreadable while the turn went ahead on what survived.
 * Only `book-unavailable` normally reaches {@link ProductChatResponseDto.faultReason}, and it does so
 * on the path where nothing about the book could be read - but any of them can arrive there, since the
 * server reports the FIRST fault it recorded, so all seven are given a sentence rather than four.
 */
export type BookChatFaultReason =
  | 'book-unavailable'
  | 'register-unreadable'
  | 'briefs-unreadable'
  | 'status-unavailable'
  | 'findings-unreadable'
  | 'escalation-unreadable'
  | 'history-unreadable';

const KNOWN_BOOK_FAULT_REASONS: readonly string[] = [
  'book-unavailable',
  'register-unreadable',
  'briefs-unreadable',
  'status-unavailable',
  'findings-unreadable',
  'escalation-unreadable',
  'history-unreadable',
];

/** Whether a wire `bookFaultReason` is one this client has a specific sentence for. */
export function isKnownBookFaultReason(
  reason: string | null | undefined
): reason is BookChatFaultReason {
  return !!reason && KNOWN_BOOK_FAULT_REASONS.includes(reason);
}
