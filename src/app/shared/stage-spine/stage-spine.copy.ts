import {
  BehindReason,
  BlockedNeed,
  SpineStageId,
  StageActionId,
  StageState,
  StageStatus,
} from './stage-spine.model';

/**
 * Every user-facing string the stage spine renders, in Hebrew and English, in one place.
 *
 * LANGUAGE RULE: the spine is BOOK-SCOPED, so it follows the BOOK language, not the app default, in both
 * densities (`StageSpineComponent.bookLanguage`). An English book renders English, left to right, even for
 * a Hebrew-speaking user.
 *
 * THE HEBREW HERE IS CLEARED BY THE NATIVE-SPEAKER SWEEP (`src/docs/HEBREW_NATIVE_REVIEW.md`), stage 4's
 * name included: `עריכת פרק` (מעברים reads as "transitions", not "passes"), overlapping stage 3's עריכה
 * knowingly. Do not "improve" a Hebrew string here without another native reading. The GUIDES corpus is NOT
 * covered by that sweep: it still calls a pass a `מעבר`, an undecided question recorded in that document.
 *
 * A STRING NEWER THAN THAT SWEEP IS NOT CLEARED, such as {@link BLOCKED_NEED_SENTENCE}, written
 * 2026-08-14 for final-r03. It carries a `// DRAFT he - needs native review` marker at its site, the same
 * convention `features/export/export-kinds.ts` uses; so does `ACTION_LABELS['open-book-proofread']`. The
 * marker, not this docstring, is what says a string is uncleared.
 *
 * TWO STANDING CONSTRAINTS THIS FILE OBEYS:
 *  - No em-dash and no en-dash anywhere. Plain hyphens, or the sentence is restructured.
 *  - No model, provider, vendor or version identity, ever - including in the `behind` reason for a
 *    cross-configuration rebuild, which is why it says "a different configuration" and not what changed.
 */

export type SpineLang = 'he' | 'en';

/** Resolve a book language code to the two label sets. Anything that is not English renders Hebrew. */
export function spineLang(bookLanguage: string | null | undefined): SpineLang {
  return (bookLanguage ?? '').trim().toLowerCase().startsWith('en') ? 'en' : 'he';
}

type Bi = Record<SpineLang, string>;

/**
 * Wrap every digit run in `<span class="iso">`, Angular's `[innerHTML]`-safe way to isolate a count
 * INSIDE a sentence rather than in its own DOM element. Digits are LTR glyphs; the marker number, chapter
 * order and behind-magnitude get the same treatment for free because they are already separate elements
 * with `unicode-bidi: isolate` in `stage-spine.component.ts`'s styles - a count embedded in a Hebrew
 * sentence (import detail, findings progress, the chapter-toggle count) has no element of its own to put
 * that CSS on, so this does the same thing at the string level. `class`, not inline `style`: Angular's
 * default HTML sanitizer (no `bypassSecurityTrust*`, matching `markdown-text.component.ts`) keeps `span`
 * and `class` but strips `style`.
 */
function isolateDigits(text: string): string {
  return text.replace(/\d+/g, digits => `<span class="iso">${digits}</span>`);
}

/**
 * The five stage names. THE CANONICAL, native-swept source, not a draft.
 * `src/docs/HEBREW_NATIVE_REVIEW.md` lists this group (inventory group 1) CLEARED, and `guides-strings.ts`'s
 * `STAGE_LABELS_HE['chapter-editing']` cites this map as the canonical name. This does NOT resolve the
 * stage-4 naming question left open there: the guide H1 and Show's citation chip still say
 * `מעברי העריכה על פרק`, an undecided terminology question, not a draft-clearance one.
 */
export const STAGE_NAMES: Record<SpineStageId, Bi> = {
  'import': { he: 'ייבוא', en: 'Import' },
  'briefs': { he: 'תקצירי ספר', en: 'Book briefs' },
  'review': { he: 'עריכה התפתחותית', en: 'Developmental review' },
  'chapter-passes': { he: 'עריכת פרק', en: 'Chapter editing passes' },
  'export': { he: 'ייצוא', en: 'Export' },
};

/**
 * The ONE state vocabulary, rendered. Note what `behind` is NOT called: not "stale", not "error", not
 * "failed". The user did nothing wrong, they edited their book, and a derived artifact now lags.
 */
export const STATE_LABELS: Record<StageState, Bi> = {
  'blocked': { he: 'חסום', en: 'Blocked' },
  'not-started': { he: 'טרם התחיל', en: 'Not started' },
  'running': { he: 'רץ עכשיו', en: 'Running now' },
  'behind': { he: 'לא מעודכן', en: 'Out of date' },
  'ready': { he: 'מוכן', en: 'Ready' },
  'unavailable': { he: 'לא זמין', en: 'Unavailable' },
};

/** Shown where a state would be, while the signals for that stage have not arrived. Not a state. */
export const UNKNOWN_LABEL: Bi = { he: 'נטען…', en: 'Loading…' };

/**
 * Stage 4's steady state. It occupies the state slot but it is NOT a state token: it says that this
 * stage has no single answer for the whole book, which is the truth rather than a tick.
 */
export const PER_CHAPTER_LABEL: Bi = { he: 'לפי פרק', en: 'Per chapter' };

/** One sentence per stage: what the stage IS. The permanent half of the progressive disclosure. */
export const STAGE_EXPLANATION: Record<SpineStageId, Bi> = {
  'import': {
    he: 'העלאת כתב היד ובדיקה כיצד חולק לפרקים.',
    en: 'Bring the manuscript in and check how it was split into chapters.',
  },
  'briefs': {
    he: 'תקציר לכל פרק, שמורכב לתקציר אחד של הספר כולו.',
    en: 'A short brief per chapter, composed into one book level brief.',
  },
  'review': {
    he: 'ממצאים על עלילה, דמויות, קצב, טון, נושא ורצף, וסימון של כל ממצא לפי הטיפול בו.',
    en: 'Findings across plot, character, pacing, tone, theme and continuity, each one marked as you work through it.',
  },
  'chapter-passes': {
    he: 'העבודה ברמת השורה נעשית פרק אחר פרק, ולכן אין לה מצב אחד לכל הספר.',
    en: 'Line level work happens chapter by chapter, so it has no single state for the whole book.',
  },
  'export': {
    he: 'הורדת הספר, או פרק אחד ממנו, כקובץ.',
    en: 'Download the book, or a single chapter of it, as a file.',
  },
};

/** Action labels. `build-briefs` and `build-review` get a rebuild wording in the `behind` state. */
const ACTION_LABELS: Record<StageActionId, Bi> = {
  'open-import': { he: 'העלאת כתב יד', en: 'Import a manuscript' },
  'build-briefs': { he: 'בניית תקצירי ספר', en: 'Build the book briefs' },
  'build-review': { he: 'בניית סקירה', en: 'Build the review' },
  'open-findings': { he: 'מעבר לממצאים', en: 'Go to the findings' },
  'open-export': { he: 'מעבר לייצוא', en: 'Go to export' },
  // c6. DRAFT he - needs native review.
  'open-book-proofread': { he: 'הגהת הספר כולו', en: 'Proofread the whole book' },
};

const REBUILD_LABELS: Partial<Record<StageActionId, Bi>> = {
  'build-briefs': { he: 'בנייה מחדש של התקצירים', en: 'Rebuild the briefs' },
  'build-review': { he: 'בנייה מחדש של הסקירה', en: 'Rebuild the review' },
};

/**
 * The label on a stage's action button. A `behind` stage says REBUILD rather than build, because the
 * thing exists and the user is refreshing it - and because "Build" beside an existing artifact reads as
 * if the previous one is gone.
 */
export function actionLabel(status: StageStatus, lang: SpineLang): string {
  if (!status.action) return '';
  if (status.state === 'behind') {
    const rebuild = REBUILD_LABELS[status.action];
    if (rebuild) return rebuild[lang];
  }
  return ACTION_LABELS[status.action][lang];
}

/**
 * The `blocked` sentence FOR A ROW WAITING ON AN EARLIER STAGE. It always NAMES that stage; a blocked row
 * that does not say what is missing is the failure this stage state exists to fix.
 *
 * IT MAY ONLY BE CALLED WITH A STAGE THAT IS ACTUALLY MISSING. The naming is the whole contract, and naming
 * a stage the author has already finished breaks it just as thoroughly as naming nothing: see
 * {@link BLOCKED_NEED_SENTENCE} for a missing thing that is not a stage.
 */
export function blockedSentence(blockedBy: SpineStageId, lang: SpineLang): string {
  const name = STAGE_NAMES[blockedBy][lang];
  return lang === 'he'
    ? `צריך קודם: ${name}.`
    : `Needs first: ${name}.`;
}

/**
 * The `blocked` sentence FOR A ROW WAITING ON SOMETHING THAT IS NOT A STAGE: it names the thing that IS
 * missing, never a stage the author has already finished.
 *
 * It keeps the "Needs first" frame and names CONTENT rather than an act of writing: a chapter imported from
 * a DOCX and never opened in the editor already holds the author's words and still yields no file, so
 * "write something" would be false. It is not a copy of `EXPORT_ERRORS.nothingWrittenBook`
 * (`features/export/export-kinds.ts`), which answers a failed click and carries the retry. The row's third
 * line ({@link exportNothingWrittenDetail}) supplies the count, so this stays short for a 300px panel. It
 * offers no action; the reason is at `blockedOnExportableContent` in `stage-spine.model.ts`.
 *
 * `Record<BlockedNeed, Bi>` makes a need with one language, or with no sentence, fail to compile. RTL: no
 * digits, brackets or Latin inside the Hebrew, so it needs neither {@link isolateDigits} nor a bidi mark,
 * and it MIRRORS with the row.
 */
export const BLOCKED_NEED_SENTENCE: Record<BlockedNeed, Bi> = {
  // DRAFT he - needs native review (written 2026-08-14; the rest of this file's Hebrew is cleared, this
  // string is not, see the file docstring).
  'exportable-content': {
    he: 'צריך קודם: פרק שיש בו תוכן שאפשר להפיק ממנו קובץ.',
    en: 'Needs first: a chapter that holds something a file can be made from.',
  },
};

/**
 * The `behind` sentence for one reason. Calm, never an error, and it always ends with what to do rather
 * than with a warning. The magnitude belongs to `chapters-changed`; the other reasons have none.
 */
export function behindSentence(reason: BehindReason, magnitude: number | null, lang: SpineLang): string {
  const n = magnitude ?? 0;
  switch (reason) {
    case 'chapters-changed':
      if (lang === 'he') {
        return n === 1
          ? 'פרק אחד השתנה מאז הבנייה האחרונה. אפשר לבנות מחדש כשנוח.'
          : `${n} פרקים השתנו מאז הבנייה האחרונה. אפשר לבנות מחדש כשנוח.`;
      }
      return n === 1
        ? 'One chapter changed since the last build. Rebuild when convenient.'
        : `${n} chapters changed since the last build. Rebuild when convenient.`;
    case 'coverage-grew':
      return lang === 'he'
        ? 'תקציר הספר נבנה מפחות פרקים מכפי שיש כעת. בנייה מחדש תכלול גם אותם.'
        : 'The composed brief covers fewer chapters than are ready now. Rebuilding includes them.';
    case 'briefs-rebuilt':
      return lang === 'he'
        ? 'תקצירי הספר נבנו מחדש אחרי הסקירה, ולכן הסקירה משקפת מצב מוקדם יותר של הספר.'
        : 'The book briefs were rebuilt after the review, so the review reflects an earlier state of the book.';
    case 'configuration-changed':
      return lang === 'he'
        ? 'הבנייה הקודמת נעשתה בהגדרה שונה מזו הפעילה כעת. כדאי לבנות מחדש.'
        : 'The previous build ran under a different configuration than the one active now. Rebuilding is advisable.';
  }
}

/**
 * The fallback `behind` sentence, used when the payload says out of date but names no reason we can
 * read. Saying only what is known beats inventing a cause.
 */
export const BEHIND_FALLBACK: Bi = {
  he: 'הספר השתנה מאז הבנייה האחרונה. אפשר לבנות מחדש כשנוח.',
  en: 'The book moved since the last build. Rebuild when convenient.',
};

/**
 * Stage 1's extra line when chapters exist but none carries text: the state token is `not-started`
 * (nothing usable exists) and this sentence keeps that from reading as a contradiction.
 *
 * `chaptersWithText === null` means NOT KNOWN and returns NO sentence. Both sentences below are positive
 * claims about the text in the book, and neither may be made from an absent number.
 *
 * Both counts get a singular form, as {@link behindSentence} and {@link behindMagnitudeLabel} do.
 */
export function importDetail(
  chapterCount: number,
  chaptersWithText: number | null,
  lang: SpineLang,
): string | null {
  if (chaptersWithText === null) return null;
  if (chapterCount > 0 && chaptersWithText === 0) {
    if (lang === 'he') {
      return isolateDigits(chapterCount === 1
        ? 'יש פרק אחד, אך עדיין אין בו טקסט.'
        : `יש ${chapterCount} פרקים, אך עדיין אין בהם טקסט.`);
    }
    return isolateDigits(chapterCount === 1
      ? 'There is one chapter, but it has no text yet.'
      : `${chapterCount} chapters exist, but none of them has any text yet.`);
  }
  if (chaptersWithText > 0) {
    if (lang === 'he') {
      const withText = chaptersWithText === 1 ? 'פרק אחד' : `${chaptersWithText}`;
      const ofTotal = chapterCount === 1 ? 'פרק אחד' : `${chapterCount} פרקים`;
      const verb = chaptersWithText === 1 ? 'מכיל' : 'מכילים';
      return isolateDigits(`${withText} מתוך ${ofTotal} ${verb} טקסט.`);
    }
    const withText = chaptersWithText === 1 ? '1' : `${chaptersWithText}`;
    const total = chapterCount === 1 ? '1' : `${chapterCount}`;
    const chapterWord = chapterCount === 1 ? 'chapter' : 'chapters';
    const verb = chaptersWithText === 1 ? 'contains' : 'contain';
    return isolateDigits(`${withText} of ${total} ${chapterWord} ${verb} text.`);
  }
  return null;
}

/**
 * Stage 3's working-through progress, from `resolvedFindingCount` and `openFindingCount` over
 * `findingCount`.
 *
 * It accounts for all THREE finding buckets. `acknowledged` findings (the API's
 * `FindingStatusBucket.Acknowledged`) are counted by NEITHER `resolved` nor `open`, so a naive "N resolved,
 * K open" sentence visibly fails to add up to the total ("2 of 5 resolved, 2 still open" reads as 4, not 5).
 * The server's buckets are TOTAL over the status vocabulary, so `total - resolved - open` is exactly the
 * acknowledged count, derived only from counts the payload carries. The acknowledged clause, like the open
 * one, is omitted when it is zero.
 */
export function findingsProgress(status: StageStatus, lang: SpineLang): string | null {
  const total = status.findingTotal;
  const resolved = status.findingResolved;
  if (total === null || resolved === null || total <= 0) return null;
  const open = status.findingOpen ?? 0;
  const acknowledged = Math.max(0, total - resolved - open);
  let sentence = lang === 'he'
    ? `${resolved} מתוך ${total} ממצאים טופלו`
    : `${resolved} of ${total} findings resolved`;
  if (acknowledged > 0) {
    sentence += lang === 'he' ? `, ${acknowledged} נצפו` : `, ${acknowledged} acknowledged`;
  }
  if (open > 0) {
    sentence += lang === 'he' ? `, ${open} עדיין פתוחים` : `, ${open} still open`;
  }
  return isolateDigits(`${sentence}.`);
}

/**
 * Stage 5's extra line when chapters exist but not one of them holds anything the exporter could put in a
 * file.
 *
 * Without it the row reads `blocked` and a bare prerequisite on a book that plainly HAS chapters, which
 * reads as the spine being wrong. The prerequisite line above ({@link BLOCKED_NEED_SENTENCE}) names the
 * missing thing; this one carries the COUNT and says what a file produced now would be.
 *
 * It reads the exporter's own count (`chaptersExportable`), so it says what the server will do. It does not
 * say "nothing has been written": a chapter imported from a DOCX and never opened in the editor has the
 * author's words in it and still nothing a file can be made from.
 *
 * Returns null when there is nothing true to add, including when the count is not known.
 */
export function exportNothingWrittenDetail(
  chapterCount: number | null,
  chaptersExportable: number | null,
  lang: SpineLang,
): string | null {
  if (chapterCount === null || chaptersExportable === null) return null;
  if (chapterCount <= 0 || chaptersExportable !== 0) return null;
  // No `isolateDigits`, deliberately: the component binds this sentence as text (`{{ detail }}`), not
  // `[innerHTML]`, so a span would be drawn literally. `behindSentence`'s `chapters-changed` count is
  // unwrapped for the same reason; the component's RTL note names both.
  if (lang === 'he') {
    return chapterCount === 1
      ? 'יש פרק אחד בספר, אך אין בו עדיין תוכן שאפשר לכתוב לקובץ, ולכן קובץ שייווצר עכשיו יהיה ריק.'
      : `יש ${chapterCount} פרקים בספר, אך אין בהם עדיין תוכן שאפשר לכתוב לקובץ, ולכן קובץ שייווצר עכשיו יהיה ריק.`;
  }
  return chapterCount === 1
    ? 'The book has one chapter, but it holds nothing that can go into a file yet, so a file made now would be empty.'
    : `The book has ${chapterCount} chapters, but they hold nothing that can go into a file yet, so a file made now would be empty.`;
}

/**
 * The `behind` magnitude, rendered as its own short badge beside the sentence, so the count gets its own
 * visual weight rather than living inside a paragraph.
 */
export function behindMagnitudeLabel(magnitude: number, lang: SpineLang): string {
  if (lang === 'he') return magnitude === 1 ? 'פרק אחד' : `${magnitude} פרקים`;
  return magnitude === 1 ? '1 chapter' : `${magnitude} chapters`;
}

/** Stage 4's entry point into the per-chapter breakdown. */
export function chapterListToggleLabel(count: number, lang: SpineLang): string {
  return isolateDigits(lang === 'he' ? `בחירת פרק (${count})` : `Choose a chapter (${count})`);
}

/** Marks one chapter in the breakdown as having a pass in flight. */
export const CHAPTER_RUNNING_LABEL: Bi = { he: 'רץ', en: 'Running' };

/** Accessible name of the spine as a whole. */
export const SPINE_ARIA_LABEL: Bi = { he: 'שלבי העבודה על הספר', en: 'Book workflow stages' };

/** Accessible name of a row's expand/collapse control, composed with the stage name by the component. */
export const DETAILS_TOGGLE_LABEL: Bi = { he: 'פרטים על השלב', en: 'Stage details' };

// The pointer from a stage row to the guide that answers it. The row's one-sentence `STAGE_EXPLANATION`
// says what the stage IS; the served guide is where an author goes for the rest, so nothing here restates
// what a guide says.

/** The row's link into its guide. */
export const STAGE_GUIDE_LINK_LABEL: Bi = {
  he: 'מדריך לשלב הזה',
  en: 'Read the guide for this stage',
};

/**
 * Said only on the ONE row whose guide is broader than its stage (Book briefs, whose guide also covers
 * the book profile, the Story Bible, asking questions about the book and the writing style). An author
 * who presses a link labelled "the guide for this stage" and lands on a document about four other things
 * has been mildly lied to, and this is the sentence that keeps that from happening.
 */
export const STAGE_GUIDE_BROADER_NOTE: Bi = {
  he: 'המדריך מכסה גם מידע על הספר.',
  en: 'That guide also covers the other book level material.',
};

// The COMPACT density is a density of the same component reading the same maps, not a second vocabulary:
// every string below exists because compact has less to say, never because it says something different.

/** Accessible name of the compact spine as a whole. */
export const COMPACT_ARIA_LABEL: Bi = {
  he: 'שלבי העבודה על הספר, תצוגה מצומצמת',
  en: 'Book workflow stages, compact view',
};

/**
 * THE HONEST "LESS". A stage the compact spine cannot compute from the payload its surface already holds
 * renders THIS, not the full spine's `Loading…`: on the books list nothing further is coming, because
 * asking would cost one status request per row and the standing rule is that compact shows less rather
 * than fetching more. "Not known here" is a statement about this SCREEN, and the fix is to open the book.
 */
export const COMPACT_UNKNOWN_LABEL: Bi = { he: 'לא ידוע מכאן', en: 'Not known here' };

/**
 * The compact spine's one line of readable text. Compact has no room for five names, and truncating them
 * is forbidden, so instead of shrinking every name it names exactly ONE stage in full.
 *
 * Which one: a RUNNING stage always wins, because carrying the running signal on every route is this
 * density's job. Otherwise it is the focus stage, the first one in canonical order that wants something
 * from the user. The `הבא:` / "Next:" wording depends on that, and `focusStageId` has to honour it: a stage
 * this screen has already settled as `ready` wants nothing and may not be named here.
 */
export function compactSummaryLine(
  stageName: string,
  stateText: string,
  running: boolean,
  lang: SpineLang,
): string {
  if (running) {
    return lang === 'he' ? `בונה עכשיו: ${stageName}` : `Building now: ${stageName}`;
  }
  return lang === 'he' ? `הבא: ${stageName}, ${stateText}` : `Next: ${stageName}, ${stateText}`;
}

/**
 * One pip's accessible name: the stage's full name and its state, so a screen reader gets from compact
 * exactly what a sighted user gets from the full spine. The pips themselves carry a number and a colour
 * only; no name is ever clipped, because no name is ever drawn.
 */
export function compactPipLabel(stageName: string, stateText: string): string {
  return `${stageName}: ${stateText}`;
}
