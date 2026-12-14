/**
 * Every user-facing string the product-chat drawer can put on screen.
 *
 * Identity: the assistant is Show / שואו, named by `drawerTitle` (see the comment on its union member),
 * by `roleAssistant` on each of its turns and by `inFlight` while it works. His face renders ONCE PER
 * CHROME SURFACE: `show-tab.png` on the dock's tab, `show-header.png` on the closed dock's launcher and
 * in the chat's empty state. An in-pane header under the tab would state the same fact twice, so there
 * is none, and a fourth chrome mount is out. The one scoped exception is the transcript, where a 20px
 * `show-header.png` sits in `.pc-role` on every assistant turn, pending one included: there it is
 * SPEAKER ATTRIBUTION among alternating turns, which the single tab cannot do. It carries `alt=""` + `aria-hidden="true"` because `roleAssistant` beside it already names him, and a
 * screen reader would otherwise announce him twice per turn.
 *
 * Voice: the chrome speaks in the FIRST PERSON, as Show, so a refusal (this assistant's normal, correct
 * behaviour) reads as a promise kept, not a malfunction; the empty state carries that honesty sentence
 * before the first refusal. This layer never rewords a refusal: its text is the server's, set by the
 * system prompt. The example chips are retrieval inputs (see their keys).
 *
 * {@link ChatStringKey} is a CLOSED union and both maps are `Record<ChatStringKey, string>`, so a typo'd
 * key or a key missing in one language fails the build. The chat is APP-LEVEL chrome: its language is
 * the app's, Hebrew by default, never the book's, since the drawer opens on routes with no book.
 *
 * Hebrew here is DRAFT and needs native-speaker review. No em-dash in any user-facing string; both
 * are pinned by `chat-strings.spec.ts`.
 *
 * Deliberately absent: token or quota counts and a "customize the assistant" affordance (no metering
 * backend or settings surface exists to back them). History-panel strings live in `history-strings.ts`
 * and launcher/close/widen copy in `dock-strings.ts`: strings travel with the control they name.
 */

import {
  BookChatFaultReason,
  ProductChatFaultReason,
  isKnownBookFaultReason,
  isKnownFaultReason,
} from '../models/product-chat';
import { ChatArtifactRef, chapterDisplayNumber } from '../models/chat-artifact-ref';

/** The two languages the chat chrome renders in. */
export type ChatChromeLang = 'he' | 'en';

/**
 * Normalize a language tag to the chat chrome's language.
 *
 * Hebrew is the default: only an explicitly English tag gets English chrome. Same rule as
 * `runChromeLang`, restated for this surface rather than imported, because the two answer different
 * questions - `runChromeLang` normalizes a BOOK's language, this one normalizes the APP's - and
 * collapsing them would make a future per-book chrome change silently move app-level chrome too.
 */
export function chatChromeLang(language: string | null | undefined): ChatChromeLang {
  return (language ?? '').trim().toLowerCase().startsWith('en') ? 'en' : 'he';
}

/** Every string the chat drawer can show. Closed on purpose: a typo'd key does not compile. */
export type ChatStringKey =
  // `drawerTitle` is the surface's NAME, "Show" / "שואו": the dock's assistant tab is labelled with it
  // (`AppDockComponent.tabLabel`), and the empty state's greeting and `roleAssistant` repeat the name
  // inside the pane, so no second header duplicates the tab.
  | 'drawerTitle'
  | 'groundingNote'
  | 'inputPlaceholder'
  | 'inputLabel'
  | 'send'
  | 'roleUser'
  | 'roleAssistant'
  | 'inFlight'
  // The citation is a feature, not a footnote: it is how the author learns the guides exist.
  | 'citationOne'
  | 'citationMany'
  | 'emptyTitle'
  | 'emptyBody'
  | 'emptyExamplesTitle'
  // The example chips are RETRIEVAL INPUTS: a click sends one verbatim to the server, where the API's
  // `GuideSelector` scores it against each guide's H1/H2 headings and frontmatter id/stage, so
  // rewording one can silently drop its answering guide out of the four the model is given. Each of the
  // six (three per language) ranks its answering guide FIRST; re-measure through the real selector
  // after any rewording, never eyeball it.
  | 'example1'
  | 'example2'
  | 'example3'
  // Starting NEW empties the transcript on screen and stops threading the stored conversation, so the
  // next question is asked in a new thread. It destroys nothing: the old conversation stays in the
  // history list, so this copy says "new", never "clear", and the confirmation says where the old one
  // goes. The second click is labelled with what it does, never a bare "OK".
  | 'newConversation'
  | 'newConversationBusy'
  | 'newConversationConfirm'
  | 'newConversationConfirmYes'
  | 'newConversationCancel'
  // Honest failure: `isGrounded === false`, or a transport fault.
  | 'faultTitle'
  | 'faultGuidesUnavailable'
  | 'faultGuidesEmpty'
  | 'faultModelUnavailable'
  | 'faultEmptyAnswer'
  | 'faultNetwork'
  | 'faultUnknown'
  | 'retry'
  // Book twins of `groundingNote`, `emptyBody` and `inFlight`, chosen on the same `book` condition in
  // the template: inside a book Show also answers from the manuscript's own artifacts, so the
  // guides-only sentences would be false there. The tutoring copy (`emptyBookBody`) takes over from
  // `emptyBodyBook` only when the book's briefs are definitely not built (`showBookEmptyState`).
  | 'groundingNoteBook'
  | 'emptyBodyBook'
  | 'inFlightBook'
  // The context line stating WHICH book the assistant is looking at, directly under the dock's tab
  // strip. A FACT, not a control: the way to change which book Show sees is to be in a different book.
  | 'bookContextLabel'
  // The title has not landed yet (or its read failed). The line still states the fact - a book IS open -
  // rather than vanishing and re-appearing, which would read as a flicker rather than as a state.
  | 'bookContextUnnamed'
  | 'bookContextAria'
  // The chapter on the context line, so the author can tell an answer about this chapter from one about
  // the book: a fact, no affordance, like the book beside it. `bookContextChapterAria` names the chapter
  // half for a screen reader, since the two values share one line with only a separator between them.
  | 'bookContextChapterAria'
  // A chapter with no title of its own still has to be nameable, so it falls back to the number the
  // author counts by ({0} is the 1-based display number, never the 0-based wire order).
  | 'bookContextChapterUnnamed'
  // The clarifying question's chips, rendered when the server says the question was about a chapter and
  // none resolved. Each chip is one chapter; clicking it RE-ASKS the same question scoped to it. Never
  // rendered when a chapter resolved, nor on a book with one chapter (client and server both enforce it).
  | 'clarifyLabel'
  // The tag on the author's own turn saying which chapter that turn was scoped to, for a turn re-asked
  // from a chip. Only there: for an ordinary turn the context line above already says it.
  | 'askedAboutChapter'
  // The book-switch marker: a book switch KEEPS the transcript and inserts a visible marker (reasoning
  // in `ProductChatComponent`'s doc). Two shapes: entering a named book, and leaving every book.
  | 'bookMarkerNow'
  | 'bookMarkerLeft'
  // Book-artifact citation label, SEPARATE from the guide citation: one source is the product's
  // documentation, the other the author's own manuscript, the distinction the grounding contract rests on.
  // ONE key, not the guide citation's singular/plural PAIR: that label names a count ("in the guide" /
  // "across the guides"), this one names a SOURCE, which does not inflect.
  | 'citationBook'
  // The per-artifact chip names. Chapter-keyed ones are built by `artifactChipLabel`, which fills in
  // the chapter NUMBER the author counts by (see `chat-artifact-ref.ts`'s order decision).
  | 'artifactChapterBrief'
  | 'artifactChapterSummary'
  | 'artifactChapterText'
  | 'artifactFinding'
  | 'artifactRegister'
  | 'artifactBookBrief'
  | 'artifactHistory'
  | 'artifactStatusSummary'
  | 'artifactStatusReview'
  | 'artifactStatusBaseline'
  // A book half that came back THIN. Rendered on a GROUNDED answer: the answer stands and one of its
  // sources was unreadable, so it is a note on a real answer, never a failure block.
  | 'bookThinNote'
  | 'faultBookUnavailable'
  | 'faultBookRegister'
  | 'faultBookBriefs'
  | 'faultBookStatus'
  | 'faultBookFindings'
  | 'faultBookEscalation'
  | 'faultBookHistory'
  // The tutoring empty state: inside a book whose briefs are definitely not built, it replaces the
  // app-level greeting and says what is missing, what Show can do once it exists, and the build action.
  | 'emptyBookTitle'
  | 'emptyBookBody'
  | 'emptyBookBuild'
  | 'emptyBookExamplesTitle'
  | 'bookExample1'
  | 'bookExample2'
  | 'bookExample3';

/**
 * Hebrew chat chrome. DRAFT he - needs native review.
 *
 * Addressed in the plural ("שאלו", "נסו"), matching the register the rest of this app's Hebrew chrome
 * already uses.
 */
export const CHAT_STRINGS_HE: Record<ChatStringKey, string> = {
  drawerTitle:       'שואו',
  groundingNote:     'אני עונה רק מתוך מדריכי המערכת, ותמיד אומר מאיזה מדריך.',

  inputPlaceholder:  'שאלו אותי איך משהו כאן עובד',
  inputLabel:        'השאלה שלכם',
  send:              'שליחה',

  roleUser:          'אתם',
  roleAssistant:     'שואו',
  inFlight:          'שואו מחפש במדריכים...',

  citationOne:       'מצאתי את זה במדריך',
  citationMany:      'מצאתי את זה במדריכים',

  emptyTitle:        'שלום, אני שואו',
  emptyBody:         'אני מכיר את המערכת מתוך המדריכים שלה, ועונה רק מתוכם. אם הם לא מכסים את השאלה, אומר לכם ולא אנחש.',
  emptyExamplesTitle: 'אפשר להתחיל מאחת מאלה',
  example1:          'איך מייבאים כתב יד?',
  example2:          'מה נדרש כדי להריץ עריכה התפתחותית על הספר?',
  example3:          'מהם מעברי העריכה על פרק?',

  newConversation:          'שיחה חדשה',
  newConversationBusy:      'אפשר להתחיל שיחה חדשה אחרי שהתשובה תגיע.',
  newConversationConfirm:   'להתחיל שיחה חדשה? הנוכחית תישאר ברשימת השיחות הקודמות.',
  newConversationConfirmYes: 'כן, שיחה חדשה',
  newConversationCancel:    'ביטול',

  faultTitle:        'לא הצלחתי לענות מתוך המדריכים',
  faultGuidesUnavailable: 'לא הצלחתי להגיע למדריכים כרגע, ולכן לא אענה מהזיכרון שלי. נסו שוב בעוד רגע.',
  faultGuidesEmpty:  'המדריכים כאן, אבל לא הצלחתי לקרוא אף אחד מהם, ולכן אין לי ממה לענות.',
  faultModelUnavailable: 'המדריכים לפניי, אבל המנוע שכותב את התשובות שלי לא הגיב. לא אנחש במקומו.',
  faultEmptyAnswer:  'המדריכים לפניי, אבל התשובה חזרה ריקה. לא אמלא אותה בעצמי.',
  faultNetwork:      'לא הצלחתי להגיע לשרת. בדקו את החיבור ונסו שוב.',
  faultUnknown:      'לא הצלחתי לבסס תשובה על המדריכים כרגע.',
  retry:             'ניסיון חוזר',

  groundingNoteBook:   'כאן אני עונה מתוך מדריכי המערכת ומתוך מה שכבר נבנה על הספר שלכם, ותמיד אומר מאיפה.',
  emptyBodyBook:       'אני מכיר את המערכת מתוך המדריכים שלה, וגם את הספר הזה מתוך מה שכבר נבנה עליו, ועונה מתוך שניהם. אם הם לא מכסים את השאלה, אומר לכם ולא אנחש.',
  inFlightBook:        'שואו מחפש במדריכים ובספר שלכם...',
  bookContextLabel:    'הספר שלפניי',
  bookContextUnnamed:  'הספר הזה',
  bookContextAria:     'הספר שהעוזר רואה כעת',
  bookContextChapterAria:     'הפרק שהעוזר רואה כעת',
  bookContextChapterUnnamed:  'פרק {0}',

  clarifyLabel:        'על איזה פרק שאלתם?',
  askedAboutChapter:   'על {0}',

  bookMarkerNow:       'מכאן והלאה אני מסתכל על {0}.',
  bookMarkerLeft:      'מכאן והלאה אני מחוץ לספר, ואענה רק על המערכת עצמה.',

  citationBook:        'מתוך הספר שלכם',

  artifactChapterBrief:   'תקציר פרק {0}',
  artifactChapterSummary: 'הסיכום שלכם לפרק {0}',
  artifactChapterText:    'הטקסט של פרק {0}',
  artifactFinding:        'ממצא מהסקירה',
  artifactRegister:       'מרשם הדמויות',
  artifactBookBrief:      'תקציר הספר',
  artifactHistory:        'מה כבר הרצתם',
  artifactStatusSummary:  'מצב תקצירי הספר',
  artifactStatusReview:   'מצב העריכה ההתפתחותית',
  artifactStatusBaseline: 'מצב סגנון הכתיבה',

  bookThinNote:        'חלק ממה שאני קורא על הספר לא היה זמין הפעם, ולכן התשובה הזו דקה מהרגיל.',

  faultBookUnavailable: 'לא הצלחתי לראות את הספר שלכם כרגע, ולכן לא אענה עליו מתוך ניחוש. נסו שוב בעוד רגע.',
  faultBookRegister:    'לא הצלחתי לקרוא את מרשם הדמויות של הספר, ולכן לא אענה על הדמויות מהזיכרון שלי.',
  faultBookBriefs:      'לא הצלחתי לקרוא את תקצירי הספר, ולכן אין לי ממה לענות עליו.',
  faultBookStatus:      'לא הצלחתי לקרוא את מצב הבניות של הספר, ולכן לא אומר לכם מה כדאי להריץ עכשיו.',
  faultBookFindings:    'לא הצלחתי לקרוא את ממצאי הסקירה, ולכן לא אתאר מה היא מצאה.',
  faultBookEscalation:  'רציתי לקרוא את הפרק עצמו ולא הצלחתי, ולכן לא אתאר מה כתוב בו.',
  faultBookHistory:     'לא הצלחתי לקרוא מה הורץ על הספר, ולכן לא אומר לכם מה כבר עשיתם.',

  emptyBookTitle:      'עוד לא בניתם תקצירים לספר הזה',
  emptyBookBody:       'אני יכול לראות את הספר שלכם ברגע שהתקצירים ייבנו. עד אז אענה על המערכת עצמה מתוך המדריכים.',
  emptyBookBuild:      'בנו את תקצירי הספר',
  emptyBookExamplesTitle: 'אחר כך אפשר לשאול אותי דברים כאלה',
  bookExample1:        'מה קורה בפרק 3?',
  bookExample2:        'מה הסקירה מצאה על הקצב?',
  bookExample3:        'מה כדאי לי להריץ עכשיו?',
};

export const CHAT_STRINGS_EN: Record<ChatStringKey, string> = {
  drawerTitle:       'Show',
  groundingNote:     'I answer from the product guides only, and I always name the one I used.',

  inputPlaceholder:  'Ask me how something here works',
  inputLabel:        'Your question',
  send:              'Send',

  roleUser:          'You',
  roleAssistant:     'Show',
  inFlight:          'Show is looking through the guides...',

  citationOne:       'I found this in the guide',
  citationMany:      'I found this across the guides',

  emptyTitle:        'Hello, I am Show',
  emptyBody:         'I know this product from its guides, and I answer only from those. If they do not cover your question, I will tell you rather than guess.',
  emptyExamplesTitle: 'You could start with one of these',
  example1:          'How do I import a manuscript?',
  example2:          'What does the developmental review need first?',
  example3:          'Which editing passes does a chapter have?',

  newConversation:          'New conversation',
  newConversationBusy:      'You can start a new conversation once this answer arrives.',
  newConversationConfirm:   'Start a new conversation? This one stays in your previous conversations.',
  newConversationConfirmYes: 'Yes, start a new one',
  newConversationCancel:    'Cancel',

  faultTitle:        'I could not answer from the guides',
  faultGuidesUnavailable: 'I could not reach the guides right now, so I will not answer from memory. Try again in a moment.',
  faultGuidesEmpty:  'The guides are here, but I could not read any of them, so I have nothing to answer from.',
  faultModelUnavailable: 'I have the guides in front of me, but the model that writes my answers did not respond. I will not guess in its place.',
  faultEmptyAnswer:  'I have the guides in front of me, but the answer came back empty. I will not fill it in myself.',
  faultNetwork:      'I could not reach the server. Check the connection and try again.',
  faultUnknown:      'I could not ground an answer in the guides right now.',
  retry:             'Try again',

  groundingNoteBook:   'Here I answer from the product guides and from what has already been built about your book, and I always name my source.',
  emptyBodyBook:       'I know this product from its guides, and I also know this book from what has already been built about it, and I answer from both. If they do not cover your question, I will tell you rather than guess.',
  inFlightBook:        'Show is looking through the guides and your book...',
  bookContextLabel:    'The book I can see',
  bookContextUnnamed:  'this book',
  bookContextAria:     'The book the assistant can currently see',
  bookContextChapterAria:     'The chapter the assistant can currently see',
  bookContextChapterUnnamed:  'Chapter {0}',

  clarifyLabel:        'Which chapter did you mean?',
  askedAboutChapter:   'About {0}',

  bookMarkerNow:       'From here on I am looking at {0}.',
  bookMarkerLeft:      'From here on I am outside any book, so I can only answer about the product.',

  citationBook:        'From your book',

  artifactChapterBrief:   'Chapter {0} brief',
  artifactChapterSummary: 'Your summary of chapter {0}',
  artifactChapterText:    'Chapter {0} text',
  artifactFinding:        'A review finding',
  artifactRegister:       'Character register',
  artifactBookBrief:      'The book brief',
  artifactHistory:        'What you have run',
  artifactStatusSummary:  'Book briefs status',
  artifactStatusReview:   'Developmental review status',
  artifactStatusBaseline: 'Writing style status',

  bookThinNote:        'Some of what I read about your book was not available this time, so this answer is thinner than usual.',

  faultBookUnavailable: 'I could not see your book right now, so I will not answer about it from guesswork. Try again in a moment.',
  faultBookRegister:    'I could not read your book\'s character register, so I will not answer about its characters from memory.',
  faultBookBriefs:      'I could not read your book briefs, so I have nothing to answer about the book from.',
  faultBookStatus:      'I could not read your book\'s build state, so I will not tell you what to run next.',
  faultBookFindings:    'I could not read the review findings, so I will not describe what the review found.',
  faultBookEscalation:  'I meant to read the chapter itself and could not, so I will not describe what is in it.',
  faultBookHistory:     'I could not read what has been run on your book, so I will not tell you what you have already done.',

  emptyBookTitle:      'This book has no briefs yet',
  emptyBookBody:       'I can see your book once its briefs are built. Until then I answer about the product itself, from the guides.',
  emptyBookBuild:      'Build the book briefs',
  emptyBookExamplesTitle: 'Afterwards you could ask me things like these',
  bookExample1:        'What happens in chapter 3?',
  bookExample2:        'What did the review say about pacing?',
  bookExample3:        'What should I run next?',
};

/** Resolve one chat string in the given chrome language. */
export function chatString(lang: ChatChromeLang, key: ChatStringKey): string {
  return (lang === 'he' ? CHAT_STRINGS_HE : CHAT_STRINGS_EN)[key];
}

/** Where each server-documented fault code's sentence lives. Keyed by the closed union, not a switch. */
const FAULT_REASON_KEYS: Record<ProductChatFaultReason, ChatStringKey> = {
  'guides-unavailable': 'faultGuidesUnavailable',
  'guides-empty':       'faultGuidesEmpty',
  'model-unavailable':  'faultModelUnavailable',
  'empty-answer':       'faultEmptyAnswer',
};

/**
 * The user-facing sentence for a server fault code.
 *
 * Every documented code has its OWN sentence: an unreachable corpus and an unresponsive model are
 * different facts, and only one means "try again in a moment". An UNRECOGNIZED code fails
 * {@link isKnownFaultReason} and gets the generic `faultUnknown`, so a new server code is never
 * mis-explained as an old one.
 *
 * `'network'` is checked first: it is this client's own label for a transport failure (set by
 * `ProductChatComponent`), not a member of {@link ProductChatFaultReason}, and keeps its own sentence.
 *
 * None of these sentences offers an answer: a fail-safe is the assistant declining to speak.
 */
export function faultMessage(lang: ChatChromeLang, reason: string | null | undefined): string {
  if (reason === 'network') return chatString(lang, 'faultNetwork');
  if (isKnownFaultReason(reason)) return chatString(lang, FAULT_REASON_KEYS[reason]);
  // The BOOK fail-safe path reports its codes through the same `faultReason` field, so they resolve
  // here or a documented refusal would read as an unknown one. The two code sets are disjoint.
  if (isKnownBookFaultReason(reason)) return chatString(lang, BOOK_FAULT_REASON_KEYS[reason]);
  return chatString(lang, 'faultUnknown');
}

/** Where each BOOK fault code's sentence lives. Keyed by the closed union, not a switch. */
const BOOK_FAULT_REASON_KEYS: Record<BookChatFaultReason, ChatStringKey> = {
  'book-unavailable':      'faultBookUnavailable',
  'register-unreadable':   'faultBookRegister',
  'briefs-unreadable':     'faultBookBriefs',
  'status-unavailable':    'faultBookStatus',
  'findings-unreadable':   'faultBookFindings',
  'escalation-unreadable': 'faultBookEscalation',
  'history-unreadable':    'faultBookHistory',
};

/**
 * The transcript's BOOK-SWITCH MARKER.
 *
 * `title` null renders "this book" rather than a Guid or an empty gap, matching the context line's own
 * fallback, so a marker written before the title landed still says something true.
 */
export function bookSwitchMarker(lang: ChatChromeLang, title: string | null): string {
  const named = title?.trim() || chatString(lang, 'bookContextUnnamed');
  return chatString(lang, 'bookMarkerNow').replace('{0}', named);
}

/** The marker for LEAVING every book. No title to interpolate: that is the whole content of it. */
export function bookLeftMarker(lang: ChatChromeLang): string {
  return chatString(lang, 'bookMarkerLeft');
}

/**
 * How a chapter is NAMED wherever this surface names one: on the context line, on a clarify chip and
 * on the "about" tag of a turn re-asked from one.
 *
 * THE TITLE ONLY, never title plus number: the title is how the author identifies the chapter in the
 * tree, and a title is often itself a chapter number that differs from the order (a chapter at order 0
 * titled "פרק 28"), so "Chapter 1: פרק 28" would leave the author asking which one Show meant.
 *
 * An UNTITLED chapter falls back to the number the author counts by, via `chapterDisplayNumber`, the
 * same conversion the citation chips use, so the two can never disagree.
 */
export function ambientChapterName(
  lang: ChatChromeLang,
  chapter: { order: number; title: string }
): string {
  const title = chapter.title?.trim();
  if (title) return title;
  return chatString(lang, 'bookContextChapterUnnamed')
    .replace('{0}', String(chapterDisplayNumber(chapter.order)));
}

/** Which string names each keyless artifact kind. Chapter-keyed kinds are handled by the label below. */
const ARTIFACT_KEYS: Record<string, ChatStringKey> = {
  'chapter-brief':   'artifactChapterBrief',
  'chapter-summary': 'artifactChapterSummary',
  'chapter-text':    'artifactChapterText',
  'finding':         'artifactFinding',
  'register':        'artifactRegister',
  'book-brief':      'artifactBookBrief',
  'history':         'artifactHistory',
};

const STATUS_KEYS: Record<string, ChatStringKey> = {
  'summary':        'artifactStatusSummary',
  'review':         'artifactStatusReview',
  'style-baseline': 'artifactStatusBaseline',
};

/**
 * The visible name of a book-artifact chip.
 *
 * THE FALLBACK IS THE RAW REF, on exactly the rule {@link guideTitle} follows: an artifact type this
 * build has never heard of is still a real thing the answer was grounded in, and showing its slug is
 * strictly better than deleting the author's only trace of where that part of the answer came from.
 *
 * Chapter numbers are the AUTHOR'S numbering, not the wire's. The refs carry `Chapter.Order`, which is
 * 0-based; `chapterDisplayNumber` is the single conversion, so the label and the destination can never
 * disagree about which chapter is meant.
 */
export function artifactChipLabel(lang: ChatChromeLang, ref: ChatArtifactRef): string {
  if (!ref.kind) return ref.raw;

  if (ref.kind === 'status') {
    const key = ref.statusKind ? STATUS_KEYS[ref.statusKind] : undefined;
    return key ? chatString(lang, key) : ref.raw;
  }

  const key = ARTIFACT_KEYS[ref.kind];
  if (!key) return ref.raw;

  const label = chatString(lang, key);
  return ref.chapterOrder === null
    ? label
    : label.replace('{0}', String(chapterDisplayNumber(ref.chapterOrder)));
}

/**
 * Guide id -> the guide's own title, per language. The ids are the server's citation contract and
 * LANGUAGE-NEUTRAL (an en/he guide pair shares one id).
 * Each title is the H1 its guide file carries, except the Hebrew `guides-index`: that guide ships only
 * as the English `README.md`, so its Hebrew entry is a client-authored label.
 *
 * A CROSS-REPO MIRROR: `chat-strings.spec.ts` pins an edit made here, and
 * `Pagedraft.Api.Tests/ProductChatCorpusTests.EveryShippedGuidesFirstH1_IsWhatTheClientsCitationTitleMapMirrors`
 * fails in the API repo on a guide H1 renamed there. Neither repo reads the other at test time, so a
 * title change is a two-repo edit.
 *
 * An id with no entry is not an error and is never dropped from the citation: {@link guideTitle} falls
 * back to the raw id. The Hebrew side may hold Latin characters, because one guide's own Hebrew title
 * contains the product name.
 */
export const GUIDE_TITLES_HE: Record<string, string> = {
  'workflow-overview':           'איך העבודה מתקדמת',
  'import':                      'ייבוא כתב היד',
  'book-setup-and-intelligence': 'מה PageDraft יודע על הספר שלכם',
  'chapter-editing-passes':      'מעברי העריכה על פרק',
  'whole-book-review':           'העריכה ההתפתחותית',
  'export':                      'ייצוא הספר',
  'faq':                         'שאלות שהעבודה מעלה',
  'guides-index':                'מדריכי PageDraft',
};

export const GUIDE_TITLES_EN: Record<string, string> = {
  'workflow-overview':           'How the work flows',
  'import':                      'Importing your manuscript',
  'book-setup-and-intelligence': 'What PageDraft knows about your book',
  'chapter-editing-passes':      'The chapter editing passes',
  'whole-book-review':           'The developmental review',
  'export':                      'Exporting your book',
  'faq':                         'Questions the work raises',
  'guides-index':                'PageDraft guides',
};

/**
 * The display title for a cited guide id, falling back to the id itself.
 *
 * The citation must survive a corpus that grew a guide this build has never seen: a raw id reads a
 * little technical, which is better than a citation that omits the guide the answer came from.
 */
export function guideTitle(lang: ChatChromeLang, id: string): string {
  const map = lang === 'he' ? GUIDE_TITLES_HE : GUIDE_TITLES_EN;
  return map[id] ?? id;
}
