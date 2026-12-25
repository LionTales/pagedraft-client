/**
 * Every user-facing string of the FEEDBACK surfaces (Show C2, c2-client): the shared vote widget, the
 * owner's triage view, and (e2) the entry link that finally makes the triage view reachable by clicking.
 *
 * ── Why its own file ──────────────────────────────────────────────────────────────────────────────
 * The rule `history-strings.ts` and `dock-strings.ts` already follow: STRINGS TRAVEL WITH THE CONTROL
 * THEY NAME. The widget is deliberately not a chat component - it is mounted on Show's answers and
 * on the suggestion cards - so putting its copy in `chat-strings.ts` would tie the reusable
 * half of this feature to the one surface it happens to have been mounted on first.
 *
 * ── Conventions inherited ─────────────────────────────────────────────────────────────────────────
 * {@link FeedbackStringKey} is a CLOSED union, so a typo'd key is a compile error, and both maps are
 * `Record<FeedbackStringKey, string>`, so a key added to one language fails the build until the other
 * has it too. App-level chrome, so HEBREW-DEFAULT and RTL-first: both surfaces are reachable with no
 * book open, so there is no book language to follow.
 *
 * Hebrew here is DRAFT and needs native-speaker review (recorded in `src/docs/HEBREW_NATIVE_REVIEW.md`,
 * "the Show C2 group"). No em-dash in any user-facing string; both are pinned by
 * `string-tables.spec.ts`.
 *
 * ── One vocabulary rule this file enforces by construction ────────────────────────────────────────
 * The STATUS TOKENS on the wire (`New`, `Triaged`, `ConfirmedBug`, `Dismissed`, `Fixed`) are never shown
 * to a reader. {@link feedbackStatusLabel} is the only way a status reaches a template, so the triage
 * view cannot accidentally render a stored token where a Hebrew word belongs. Same for the verdicts.
 */

import { ChatChromeLang } from './chat-strings';
import {
  FEEDBACK_AREA_SUGGESTION_CARD,
  FEEDBACK_TARGET_ANALYSIS_SUGGESTION,
  FEEDBACK_TEXT_MAX,
  FeedbackStatus,
  FeedbackVerdict,
} from '../models/feedback';
import { ownValue } from '../utils/own-value';

/** Every string the two feedback surfaces can show. Closed on purpose. */
export type FeedbackStringKey =
  // ── the affordance that opens the triage view, wherever it is mounted (e2) ──
  // Here rather than in the dashboard's own label map, on the rule `helpLink` already follows in
  // `guides-strings.ts`: the affordance is named by the SURFACE IT OPENS, so a second mount site cannot
  // end up calling the same page something else.
  | 'entryLink'
  | 'entryLinkAria'
  // ── the way BACK OUT of the triage view (c08) ──
  // e2 made this page a one-click destination and left it with no exit, which is the same bug e2 was
  // written to fix, one step further in. The label is deliberately the SAME sentence
  // `guides-strings.ts` uses for its own back link, because the two are the same affordance pointing at
  // the same page and an app with two names for `/books` teaches the reader nothing.
  | 'backToBooks'
  // ── the widget ──
  // The pair of thumbs. `Aria` variants exist because the buttons are ICON-ONLY: a glyph has no
  // computed name, so unlike the history trigger (whose visible label names it) these genuinely need
  // one, and there is no visible text for an aria-label to discard.
  | 'voteUpAria'
  | 'voteDownAria'
  | 'voteRetractAria'
  // The accessible name of the thumbs group.
  | 'voteGroupAria'
  // The same things on a suggestion card; `feedbackAreaString` picks them.
  | 'voteUpAriaSuggestion'
  | 'voteDownAriaSuggestion'
  | 'noteTitleSuggestion'
  | 'voteGroupAriaSuggestion'
  // The note. Offered automatically on a down-vote (that is when a reader has something to say) and on
  // demand otherwise, which is why the affordance has its own label as well.
  | 'noteAdd'
  | 'noteEdit'
  | 'noteTitle'
  | 'notePlaceholder'
  | 'noteSave'
  | 'noteCancel'
  | 'noteCounter'
  | 'noteTooLong'
  | 'noteSaving'
  // Outcomes. The thank-you is the only positive confirmation; the failure notice is NON-BLOCKING and
  // says the vote did not land, because the widget has already reverted to the state the server holds.
  | 'voteThanks'
  | 'voteFailed'
  | 'retractFailed'
  // ── the triage view ──
  | 'triageTitle'
  | 'triageIntro'
  | 'triagePrivacy'
  | 'triageLoading'
  | 'triageEmpty'
  | 'triageLoadError'
  | 'triageRetry'
  // filters
  | 'filterTitle'
  | 'filterArea'
  | 'filterStatus'
  | 'filterVerdict'
  | 'filterBook'
  | 'filterAny'
  | 'filterBookPlaceholder'
  | 'filterClear'
  // list
  | 'listCount'
  | 'listOpen'
  | 'listNoNote'
  | 'listTargetDeleted'
  | 'pageLabel'
  | 'pageNewer'
  | 'pageOlder'
  // detail
  | 'detailBack'
  | 'detailLoading'
  | 'detailLoadError'
  | 'detailCreated'
  | 'detailStatusChanged'
  | 'detailNote'
  | 'detailContext'
  | 'detailContextRoute'
  | 'detailContextBook'
  | 'detailContextChapter'
  | 'detailContextLanguage'
  | 'detailContextClass'
  | 'detailContextRule'
  | 'detailContextNone'
  // evidence
  | 'evidenceTitle'
  | 'evidenceQuestion'
  | 'evidenceAnswer'
  | 'evidenceAnswerFailed'
  | 'evidenceConversation'
  | 'evidenceGrounding'
  | 'evidenceGuides'
  | 'evidenceArtifacts'
  | 'evidenceNoGrounding'
  | 'evidenceUnavailable'
  | 'evidenceTargetDeleted'
  | 'evidenceTargetMissing'
  | 'evidenceNotComposable'
  // evidence of a vote on a suggestion
  | 'evidenceTargetDeletedSuggestion'
  | 'suggestionType'
  | 'suggestionChapter'
  | 'suggestionClass'
  | 'suggestionClassLate'
  | 'suggestionRule'
  | 'suggestionRuleNone'
  | 'suggestionCategory'
  | 'suggestionOutcome'
  | 'suggestionOriginal'
  | 'suggestionSuggested'
  | 'suggestionEmptyText'
  | 'suggestionInContext'
  | 'suggestionReason'
  | 'outcomePending'
  | 'outcomeAccepted'
  | 'outcomeDismissed'
  | 'outcomeReverted'
  | 'outcomeSuperseded'
  | 'outcomeOutdated'
  // transitions
  | 'statusTitle'
  | 'statusCurrent'
  | 'statusNone'
  | 'statusSaving'
  | 'statusFailed'
  | 'statusNotAllowed'
  // the vocabularies, rendered
  | 'verdictUp'
  | 'verdictDown'
  | 'statusNew'
  | 'statusTriaged'
  | 'statusConfirmedBug'
  | 'statusDismissed'
  | 'statusFixed';

/**
 * Hebrew feedback chrome. DRAFT he - needs native review.
 *
 * Addressed in the plural, matching the register the rest of this app's Hebrew chrome uses. The triage
 * half is read by the owner alone and is deliberately plainer than the widget half, which an author
 * reads: v1 of triage is a reading tool, not a product.
 */
export const FEEDBACK_STRINGS_HE: Record<FeedbackStringKey, string> = {
  entryLink:         'משוב',
  entryLinkAria:     'פתיחת רשימת המשוב',
  backToBooks:       'חזרה לרשימת הספרים',   // DRAFT he - needs native review; same wording as guides-strings

  voteUpAria:        'התשובה עזרה',
  voteDownAria:      'התשובה לא עזרה',
  voteRetractAria:   'ביטול הדירוג',
  voteGroupAria:     'דירוג התשובה',
  voteGroupAriaSuggestion: 'דירוג ההצעה',
  voteUpAriaSuggestion:   'ההצעה עזרה',
  voteDownAriaSuggestion: 'ההצעה לא עזרה',
  noteTitleSuggestion:    'מה כדאי לדעת על ההצעה הזו?',

  noteAdd:           'הוספת הערה',
  noteEdit:          'עריכת ההערה',
  noteTitle:         'מה היה חסר?',
  notePlaceholder:   'אפשר לכתוב כאן מה לא עבד. ההערה נשמרת אצלנו בלבד.',
  noteSave:          'שמירת ההערה',
  noteCancel:        'ביטול',
  noteCounter:       '{0} מתוך {1} תווים',
  noteTooLong:       'ההערה ארוכה מדי. אפשר לקצר ולשמור שוב.',
  noteSaving:        'שומר...',

  voteThanks:        'תודה, נרשם.',
  voteFailed:        'לא הצלחתי לשמור את הדירוג. נסו שוב בעוד רגע.',
  retractFailed:     'לא הצלחתי לבטל את הדירוג. נסו שוב בעוד רגע.',

  triageTitle:       'משוב',
  triageIntro:       'כל הדירוגים שהתקבלו, החדשים ראשונים.',
  triagePrivacy:     'הראיות נקראות כאן בלבד ואינן יוצאות מהמסד.',
  triageLoading:     'טוען את המשוב...',
  triageEmpty:       'אין כאן שורות שמתאימות לסינון הנוכחי.',
  triageLoadError:   'לא הצלחתי לטעון את המשוב. נסו שוב בעוד רגע.',
  triageRetry:       'ניסיון חוזר',

  filterTitle:       'סינון',
  filterArea:        'אזור',
  filterStatus:      'סטטוס',
  filterVerdict:     'דירוג',
  filterBook:        'ספר',
  filterAny:         'הכול',
  filterBookPlaceholder: 'מזהה ספר',
  filterClear:       'ניקוי הסינון',

  listCount:         'שורות: {0}',
  listOpen:          'פתיחה',
  listNoNote:        'בלי הערה',
  listTargetDeleted: 'היעד נמחק',
  pageLabel:         'עמוד {0}',
  pageNewer:         'חדשות יותר',
  pageOlder:         'ישנות יותר',

  detailBack:        'חזרה לרשימה',
  detailLoading:     'טוען את השורה...',
  detailLoadError:   'לא הצלחתי לטעון את השורה. נסו שוב בעוד רגע.',
  detailCreated:     'נרשם',
  detailStatusChanged: 'שינוי סטטוס אחרון',
  detailNote:        'ההערה של הקורא',
  detailContext:     'ההקשר בזמן הדירוג',
  detailContextRoute: 'מסך',
  detailContextBook: 'ספר',
  detailContextChapter: 'פרק',
  detailContextLanguage: 'שפת ממשק',
  detailContextClass: 'סוג התיקון',
  detailContextRule: 'כלל',
  detailContextNone: 'לא נשמר הקשר.',

  evidenceTitle:     'הראיות',
  evidenceQuestion:  'השאלה',
  evidenceAnswer:    'התשובה',
  evidenceAnswerFailed: 'התשובה הזו נכשלה, והדירוג ניתן על הכישלון עצמו.',
  evidenceConversation: 'השיחה',
  evidenceGrounding: 'על מה התשובה מסתמכת',
  evidenceGuides:    'מדריכים',
  evidenceArtifacts: 'מתוך הספר',
  evidenceNoGrounding: 'לא נשמר על מה התשובה הזו מסתמכת.',
  evidenceUnavailable: 'אי אפשר להציג את הראיות.',
  evidenceTargetDeleted: 'השיחה נמחקה, והשורה נשמרה בכוונה כדי שהמידע לא יאבד.',
  evidenceTargetMissing: 'היעד לא נמצא, ולא סומן כנמחק. שווה בדיקה.',
  evidenceNotComposable: 'לסוג היעד הזה עוד אין הרכבה של ראיות.',

  evidenceTargetDeletedSuggestion: 'הפרק או הספר של ההצעה נמחק, והשורה נשמרה בכוונה כדי שהמידע לא יאבד.',
  suggestionType:    'סוג הניתוח',
  suggestionChapter: 'פרק',
  suggestionClass:   'סוג התיקון',
  suggestionClassLate: 'נקבע עכשיו מהטקסט, לא נשמר עם ההצעה',
  suggestionRule:    'כלל',
  suggestionRuleNone: 'ללא כלל, ההצעה באה מהמודל',
  suggestionCategory: 'קטגוריה כפי שנשמרה',
  suggestionOutcome: 'מה קרה להצעה',
  suggestionOriginal: 'הטקסט המקורי',
  suggestionSuggested: 'הטקסט המוצע',
  suggestionEmptyText: '(ריק)',
  suggestionInContext: 'בתוך המשפט',
  suggestionReason:  'הנימוק',
  outcomePending:    'ממתינה',
  outcomeAccepted:   'הוחלה',
  outcomeDismissed:  'נדחתה',
  outcomeReverted:   'בוטלה אחרי שהוחלה',
  outcomeSuperseded: 'הוחלפה בהרצה חדשה',
  outcomeOutdated:   'התיישנה, הטקסט השתנה',

  statusTitle:       'סטטוס',
  statusCurrent:     'עכשיו',
  statusNone:        'אין מכאן מעבר אפשרי.',
  statusSaving:      'מעדכן...',
  statusFailed:      'לא הצלחתי לעדכן את הסטטוס. נסו שוב בעוד רגע.',
  statusNotAllowed:  'המעבר הזה לא מותר.',

  verdictUp:         'עזר',
  verdictDown:       'לא עזר',
  statusNew:         'חדש',
  statusTriaged:     'נקרא',
  statusConfirmedBug: 'באג מאושר',
  statusDismissed:   'נדחה',
  statusFixed:       'תוקן',
};

export const FEEDBACK_STRINGS_EN: Record<FeedbackStringKey, string> = {
  entryLink:         'Feedback',
  entryLinkAria:     'Open the feedback list',
  backToBooks:       'Back to the books',

  voteUpAria:        'This answer helped',
  voteDownAria:      'This answer did not help',
  voteRetractAria:   'Undo this rating',
  voteGroupAria:     'Rate this answer',
  voteGroupAriaSuggestion: 'Rate this suggestion',
  voteUpAriaSuggestion:   'This suggestion helped',
  voteDownAriaSuggestion: 'This suggestion did not help',
  noteTitleSuggestion:    'What should we know about this suggestion?',

  noteAdd:           'Add a note',
  noteEdit:          'Edit your note',
  noteTitle:         'What was missing?',
  notePlaceholder:   'Tell us what did not work. The note is kept here only.',
  noteSave:          'Save the note',
  noteCancel:        'Cancel',
  noteCounter:       '{0} of {1} characters',
  noteTooLong:       'That note is too long. Shorten it and save again.',
  noteSaving:        'Saving...',

  voteThanks:        'Thanks, that is recorded.',
  voteFailed:        'I could not save your rating. Try again in a moment.',
  retractFailed:     'I could not undo your rating. Try again in a moment.',

  triageTitle:       'Feedback',
  triageIntro:       'Every rating received, newest first.',
  triagePrivacy:     'Evidence is read here and never leaves the database.',
  triageLoading:     'Loading feedback...',
  triageEmpty:       'No rows match the current filter.',
  triageLoadError:   'I could not load the feedback. Try again in a moment.',
  triageRetry:       'Try again',

  filterTitle:       'Filter',
  filterArea:        'Area',
  filterStatus:      'Status',
  filterVerdict:     'Verdict',
  filterBook:        'Book',
  filterAny:         'Any',
  filterBookPlaceholder: 'Book id',
  filterClear:       'Clear the filter',

  listCount:         'Rows: {0}',
  listOpen:          'Open',
  listNoNote:        'No note',
  listTargetDeleted: 'Target deleted',
  pageLabel:         'Page {0}',
  pageNewer:         'Newer',
  pageOlder:         'Older',

  detailBack:        'Back to the list',
  detailLoading:     'Loading the row...',
  detailLoadError:   'I could not load that row. Try again in a moment.',
  detailCreated:     'Recorded',
  detailStatusChanged: 'Status last changed',
  detailNote:        "The reader's note",
  detailContext:     'Context at vote time',
  detailContextRoute: 'Screen',
  detailContextBook: 'Book',
  detailContextChapter: 'Chapter',
  detailContextLanguage: 'UI language',
  detailContextClass: 'Edit class',
  detailContextRule: 'Rule',
  detailContextNone: 'No context was stored.',

  evidenceTitle:     'Evidence',
  evidenceQuestion:  'The question',
  evidenceAnswer:    'The answer',
  evidenceAnswerFailed: 'This answer failed, and the rating is about the failure itself.',
  evidenceConversation: 'Conversation',
  evidenceGrounding: 'Grounding',
  evidenceGuides:    'Guides',
  evidenceArtifacts: 'From the book',
  evidenceNoGrounding: 'No grounding was stored for this answer.',
  evidenceUnavailable: 'The evidence cannot be shown.',
  evidenceTargetDeleted: 'The conversation was deleted. This row was kept on purpose so the signal is not lost.',
  evidenceTargetMissing: 'The target is gone and was never tombstoned. Worth a look.',
  evidenceNotComposable: 'This target type has no evidence composer yet.',

  evidenceTargetDeletedSuggestion: 'The chapter or book of this suggestion was deleted. This row was kept on purpose so the signal is not lost.',
  suggestionType:    'Analysis',
  suggestionChapter: 'Chapter',
  suggestionClass:   'Edit class',
  suggestionClassLate: 'read from the text now, not stored with the suggestion',
  suggestionRule:    'Rule',
  suggestionRuleNone: "None, the suggestion is the model's",
  suggestionCategory: 'Category as stored',
  suggestionOutcome: 'What happened to it',
  suggestionOriginal: 'Original text',
  suggestionSuggested: 'Suggested text',
  suggestionEmptyText: '(empty)',
  suggestionInContext: 'In its sentence',
  suggestionReason:  'Reason given',
  outcomePending:    'Pending',
  outcomeAccepted:   'Accepted',
  outcomeDismissed:  'Dismissed',
  outcomeReverted:   'Reverted after it was accepted',
  outcomeSuperseded: 'Replaced by a new run',
  outcomeOutdated:   'Outdated, the text changed',

  statusTitle:       'Status',
  statusCurrent:     'Now',
  statusNone:        'There is no legal move from here.',
  statusSaving:      'Updating...',
  statusFailed:      'I could not update the status. Try again in a moment.',
  statusNotAllowed:  'That move is not allowed.',

  verdictUp:         'Helped',
  verdictDown:       'Did not help',
  statusNew:         'New',
  statusTriaged:     'Triaged',
  statusConfirmedBug: 'Confirmed bug',
  statusDismissed:   'Dismissed',
  statusFixed:       'Fixed',
};

/** Resolve one feedback string in the given chrome language. */
export function feedbackString(lang: ChatChromeLang, key: FeedbackStringKey): string {
  return (lang === 'he' ? FEEDBACK_STRINGS_HE : FEEDBACK_STRINGS_EN)[key];
}

const SUGGESTION_KEYS: Partial<Record<FeedbackStringKey, FeedbackStringKey>> = {
  voteUpAria: 'voteUpAriaSuggestion',
  voteDownAria: 'voteDownAriaSuggestion',
  noteTitle: 'noteTitleSuggestion',
  voteGroupAria: 'voteGroupAriaSuggestion',
};

/** One vote-widget string, in the wording of the thing voted on. An area with no wording of its own gets Show's. */
export function feedbackAreaString(lang: ChatChromeLang, area: string, key: FeedbackStringKey): string {
  const own = area === FEEDBACK_AREA_SUGGESTION_CARD ? SUGGESTION_KEYS[key] : undefined;
  return feedbackString(lang, own ?? key);
}

const OUTCOME_KEYS: Readonly<Record<string, FeedbackStringKey>> = {
  Accepted: 'outcomeAccepted',
  Dismissed: 'outcomeDismissed',
  Reverted: 'outcomeReverted',
  Superseded: 'outcomeSuperseded',
  Outdated: 'outcomeOutdated',
};

/** What became of a suggestion, in words. None stored means pending; an unknown token shows as sent. */
export function suggestionOutcomeLabel(lang: ChatChromeLang, outcome: string | null | undefined): string {
  if (!outcome) return feedbackString(lang, 'outcomePending');
  const key = ownValue(OUTCOME_KEYS, outcome);
  return key ? feedbackString(lang, key) : outcome;
}

/** The note counter, already filled in. One function so the two surfaces cannot count differently. */
export function noteCounterLabel(lang: ChatChromeLang, used: number): string {
  return feedbackString(lang, 'noteCounter')
    .replace('{0}', String(used))
    .replace('{1}', String(FEEDBACK_TEXT_MAX));
}

/**
 * A verdict, in words.
 *
 * FALLS BACK TO THE RAW TOKEN for a verdict this client does not know, on the same rule the citation
 * chips follow for an unknown guide: a server that grows a third verdict should degrade to showing what
 * it said, never to a blank cell that hides a row's whole point.
 */
export function feedbackVerdictLabel(lang: ChatChromeLang, verdict: string | null | undefined): string {
  if (verdict === 'up') return feedbackString(lang, 'verdictUp');
  if (verdict === 'down') return feedbackString(lang, 'verdictDown');
  return verdict ?? '';
}

const STATUS_KEYS: Readonly<Record<FeedbackStatus, FeedbackStringKey>> = {
  New: 'statusNew',
  Triaged: 'statusTriaged',
  ConfirmedBug: 'statusConfirmedBug',
  Dismissed: 'statusDismissed',
  Fixed: 'statusFixed',
};

/** A status, in words. Same unknown-token fallback as {@link feedbackVerdictLabel}. */
export function feedbackStatusLabel(lang: ChatChromeLang, status: string | null | undefined): string {
  const key = ownValue<FeedbackStringKey>(STATUS_KEYS, status);
  return key ? feedbackString(lang, key) : (status ?? '');
}

/**
 * Why the evidence join came back empty, in words.
 *
 * The three reasons are NOT interchangeable and are deliberately worded apart: `targetDeleted` is the
 * system working as d1 designed it (the row was kept on purpose), `targetMissing` is a row that vanished
 * without going through a delete path (or a vote stored while one ran) and is worth investigating, and `targetTypeNotComposable` is a
 * mount whose evidence composer has not been written yet. Collapsing them into one sentence would hide
 * the only one of the three that is a defect. What was deleted depends on the target type, so that sentence
 * has one wording for a conversation and one for a suggestion.
 */
export function evidenceUnavailableLabel(
  lang: ChatChromeLang,
  reason: string | null | undefined,
  targetType?: string | null
): string {
  switch (reason) {
    case 'targetDeleted':
      return feedbackString(
        lang,
        targetType === FEEDBACK_TARGET_ANALYSIS_SUGGESTION
          ? 'evidenceTargetDeletedSuggestion'
          : 'evidenceTargetDeleted'
      );
    case 'targetMissing':
      return feedbackString(lang, 'evidenceTargetMissing');
    case 'targetTypeNotComposable':
      return feedbackString(lang, 'evidenceNotComposable');
    default:
      return feedbackString(lang, 'evidenceUnavailable');
  }
}
