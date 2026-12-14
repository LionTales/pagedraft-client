import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
  ChangeDetectorRef,
  Component,
  Input,
  OnChanges,
  OnDestroy,
  SimpleChanges,
} from '@angular/core';
import { Subscription } from 'rxjs';
import {
  CharacterRegisterCoverageDto,
  CharacterRegisterDto,
  CharacterRegisterEditDto,
  CharacterRegisterEntryDto,
} from '../../core/models/character-register';
import { CharacterRegisterService } from '../../core/services/character-register.service';
import { formatRelativeTime } from '../../core/utils/relative-time';

/** Every string this surface can put on screen. Closed union: a typo'd key is a compile error. */
export type CharacterRegisterLabelKey =
  // chrome
  | 'title'
  | 'subtitle'
  | 'reload'
  | 'reloading'
  | 'loading'
  | 'loadError'
  | 'updated'
  // provenance vocabulary (the feature)
  | 'legendConfirmed'
  | 'legendExtracted'
  | 'badgeConfirmed'
  | 'badgeExtracted'
  | 'badgeAuthorAdded'
  | 'attentionNone'
  | 'attentionSome'
  // coverage: how much of the book the register reflects (server truth)
  | 'coverageCounts'
  | 'coverageGrows'
  | 'coveragePreLedger'
  | 'coverageComplete'
  | 'coverageNothingToRead'
  | 'coverageNoChapters'
  | 'coverageStale'
  | 'coverageUnscannable'
  | 'coverageLastScanned'
  // fields
  | 'fieldGender'
  | 'fieldAliases'
  | 'fieldRole'
  | 'noGender'
  | 'noAliases'
  | 'noRole'
  | 'genderMale'
  | 'genderFemale'
  | 'genderUnknown'
  | 'genderClear'
  // actions
  | 'edit'
  | 'save'
  | 'saving'
  | 'cancel'
  | 'confirmGender'
  | 'confirmAliases'
  | 'notACharacter'
  | 'restore'
  | 'addTitle'
  | 'addOpen'
  | 'addName'
  | 'addNamePlaceholder'
  | 'addSubmit'
  | 'addNameRequired'
  | 'aliasesPlaceholder'
  | 'aliasesHint'
  // states
  | 'emptyNeverBuiltTitle'
  | 'emptyNeverBuiltBody'
  | 'emptyBuiltNoCharacters'
  | 'emptyAllSuppressed'
  | 'suppressedTitle'
  | 'suppressedHint'
  | 'saveFailed'
  | 'nothingChanged';

/**
 * Hebrew chrome. DRAFT: every string here needs native-speaker review before sign-off (standing
 * convention). No em-dash in any user-facing string.
 */
export const CHARACTER_REGISTER_LABELS_HE: Record<CharacterRegisterLabelKey, string> = {
  title: 'מאגר הדמויות',
  subtitle: 'הדמויות שהניתוח מכיר. תיקון שלכם גובר על הניחוש בכל ניתוח הבא.',
  reload: 'רענון',
  reloading: 'מרענן...',
  loading: 'טוען את מאגר הדמויות...',
  loadError: 'שגיאה בטעינת מאגר הדמויות. נסו שוב.',
  updated: 'עודכן',

  legendConfirmed: 'אושר על ידכם',
  legendExtracted: 'ניחוש של המערכת',
  badgeConfirmed: 'מאושר',
  badgeExtracted: 'ניחוש',
  badgeAuthorAdded: 'נוסף על ידכם',
  attentionNone: 'כל הערכים אושרו על ידכם.',
  attentionSome: 'ערכים שעדיין לא אושרו:',

  // DRAFT (Hebrew), and shipping that way BY DECISION (2026-08-06): the nine coverage strings below
  // have not had a native-speaker pass on wording or word-order, and the author chose to ship them and
  // correct them from QA and POC-user feedback instead of blocking on one. So this marker is a standing
  // invitation to improve the copy, NOT an unmet release gate - do not read it as work that was missed.
  // `{covered}` / `{total}` / `{stale}` / `{unscannable}` are filled with the SERVER's numbers; they sit
  // inside the sentence so each language keeps its own word order, and any rewrite must preserve them
  // verbatim (a spec pins he/en placeholder parity).
  coverageCounts: 'פרקים שהמאגר משקף: {covered} מתוך {total}.',
  coverageGrows: 'המאגר מתמלא ככל שמריצים את הניתוחים שקוראים אותו.',
  coveragePreLedger:
    'עדיין לא נספר אף פרק. מה שכבר יש במאגר נרשם לפני שהתחילה הספירה לפי פרקים, ומכאן והלאה הפרקים נספרים ככל שמריצים את הניתוחים שקוראים את המאגר.',
  coverageComplete: 'כל פרק שיש בו טקסט כבר תרם למאגר.',
  coverageNothingToRead: 'אין בספר פרק שיש בו טקסט שהניתוח יכול לקרוא, ולכן אין עדיין מה לשקף במאגר.',
  coverageNoChapters: 'אין עדיין פרקים בספר, ולכן אין מה לשקף במאגר.',
  coverageStale: 'פרקים שהשתנו מאז שנקראו: {stale}. כל אחד מהם ייקרא שוב בניתוח הבא שקורא את המאגר.',
  coverageUnscannable: 'פרקים שאין בהם טקסט לקריאה: {unscannable}.',
  coverageLastScanned: 'נקרא לאחרונה',

  fieldGender: 'מגדר',
  fieldAliases: 'כינויים',
  fieldRole: 'תפקיד',
  noGender: 'לא נקבע',
  noAliases: 'אין כינויים',
  noRole: 'לא נקבע',
  genderMale: 'זכר',
  genderFemale: 'נקבה',
  genderUnknown: 'לא ידוע',
  genderClear: 'ללא מגדר',

  edit: 'עריכה',
  save: 'שמירה',
  saving: 'שומר...',
  cancel: 'ביטול',
  confirmGender: 'אשרו את המגדר',
  confirmAliases: 'אשרו את הכינויים',
  notACharacter: 'זו לא דמות',
  restore: 'החזרה לרשימה',
  addTitle: 'הוספת דמות',
  addOpen: 'הוספת דמות',
  addName: 'שם',
  addNamePlaceholder: 'שם הדמות',
  addSubmit: 'הוספה',
  addNameRequired: 'יש להזין שם.',
  aliasesPlaceholder: 'כינוי, כינוי נוסף',
  aliasesHint: 'הפרידו כינויים בפסיק.',

  emptyNeverBuiltTitle: 'מאגר הדמויות עדיין לא נבנה',
  emptyNeverBuiltBody:
    'המאגר נבנה אוטומטית בריצת הניתוח הראשונה שזקוקה לו. אפשר גם להוסיף דמות כאן כבר עכשיו.',
  emptyBuiltNoCharacters: 'המאגר נבנה, אך אין בו דמויות.',
  // DRAFT (Hebrew): verify wording/word-order with the user before sign-off.
  emptyAllSuppressed: 'כל השמות במאגר מסומנים כלא דמויות, ולכן אין כרגע דמויות פעילות. אפשר להחזיר שם מהרשימה שלמטה.',
  suppressedTitle: 'סומנו כלא דמויות',
  suppressedHint: 'שמות אלה לא נשלחים לניתוח, וריצה חדשה לא תחזיר אותם.',
  saveFailed: 'השמירה נכשלה. השינוי לא נשמר והרשימה חזרה למצב שבשרת.',
  nothingChanged: 'לא שיניתם דבר, ולכן לא נשמר עדכון. הערך עדיין מסומן כניחוש. כדי לאשר אותו כנכון, השתמשו בכפתור האישור שליד השדה.',
};

/** English chrome. No em-dash in any user-facing string. */
export const CHARACTER_REGISTER_LABELS_EN: Record<CharacterRegisterLabelKey, string> = {
  title: 'Character register',
  subtitle: 'The characters the analysis knows about. Your corrections beat the guess on every later run.',
  reload: 'Reload',
  reloading: 'Reloading...',
  loading: 'Loading the character register...',
  loadError: 'Failed to load the character register. Try again.',
  updated: 'Updated',

  legendConfirmed: 'Confirmed by you',
  legendExtracted: 'Guessed by the system',
  badgeConfirmed: 'Confirmed',
  badgeExtracted: 'Guessed',
  badgeAuthorAdded: 'Added by you',
  attentionNone: 'Every value has been confirmed by you.',
  attentionSome: 'Values not confirmed yet:',

  coverageCounts: 'Chapters reflected in the register: {covered} of {total}.',
  coverageGrows: 'It fills in as you run the analyses that read the register.',
  coveragePreLedger:
    'No chapter has been counted yet. What the register already holds was recorded before this per-chapter count began, and chapters are counted from here on as you run the analyses that read the register.',
  coverageComplete: 'Every chapter that holds text has contributed to the register.',
  coverageNothingToRead:
    'No chapter in this book holds text an analysis can read, so there is nothing for the register to reflect yet.',
  coverageNoChapters: 'This book has no chapters yet, so there is nothing for the register to reflect.',
  coverageStale:
    'Chapters changed since they were read: {stale}. Each one is read again the next time an analysis that reads the register runs on it.',
  coverageUnscannable: 'Chapters holding no text to read: {unscannable}.',
  coverageLastScanned: 'Last read',

  fieldGender: 'Gender',
  fieldAliases: 'Aliases',
  fieldRole: 'Role',
  noGender: 'Not set',
  noAliases: 'No aliases',
  noRole: 'Not set',
  genderMale: 'Male',
  genderFemale: 'Female',
  genderUnknown: 'Unknown',
  genderClear: 'No gender',

  edit: 'Edit',
  save: 'Save',
  saving: 'Saving...',
  cancel: 'Cancel',
  confirmGender: 'Confirm the gender',
  confirmAliases: 'Confirm the aliases',
  notACharacter: 'Not a character',
  restore: 'Restore to the list',
  addTitle: 'Add a character',
  addOpen: 'Add a character',
  addName: 'Name',
  addNamePlaceholder: 'Character name',
  addSubmit: 'Add',
  addNameRequired: 'A name is required.',
  aliasesPlaceholder: 'alias, another alias',
  aliasesHint: 'Separate aliases with a comma.',

  emptyNeverBuiltTitle: 'This register has not been built yet',
  emptyNeverBuiltBody:
    'It is built automatically on the first analysis run that needs it. You can also add a character here right now.',
  emptyBuiltNoCharacters: 'The register was built, but it holds no characters.',
  emptyAllSuppressed:
    'Every name in this register is marked as not a character, so there are no active characters right now. You can restore one from the list below.',
  suppressedTitle: 'Marked as not characters',
  suppressedHint: 'These names are kept out of the analysis, and a new run will not bring them back.',
  saveFailed: 'The save failed. Nothing was changed and the list is back to what the server holds.',
  nothingChanged: 'You did not change anything, so nothing was saved. The value is still marked as a guess. To confirm it as correct, use the Confirm button next to the field.',
};

/** The gender values the extractor emits, plus the explicit "confirmed, no gender" clear. */
const GENDER_OPTIONS = ['male', 'female', 'unknown'] as const;

/**
 * The author's edit surface over the book's character register. Its point is which values a human
 * CONFIRMED and which the extractor GUESSED, shown as a per-field badge (text + glyph, never colour alone).
 * Optimistic updates: `register` is the last server truth, never mutated; `characters` is the working copy,
 * patched BY INDEX (never by re-deriving the server's matching key). Success replaces it with the server's
 * register; failure rolls back to the pre-patch list (a rejected batch writes nothing). ADD is not
 * optimistic: the server decides whether a name creates an entry or matches one by alias. An ABSENT
 * `gender`/`aliases` means "untouched", a PRESENT one "set AND confirm"; `hasRegister: false` (a 200) is
 * the server's "never built", never inferred from an empty list.
 *
 * Coverage is a line of FACT with no scan control: it grows as the author runs the analyses that read the
 * register (`PromptFactory.RendersCharacterRegister` on the server), so the copy never implies it is
 * complete. Every number comes from `register.coverage`, never from `characters` (who was found is not
 * which chapters were read). he/en parity, `[dir]` from the BOOK language, no em-dash.
 */
@Component({
  selector: 'app-character-register',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './character-register.component.html',
  styleUrl: './character-register.component.scss',
})
export class CharacterRegisterComponent implements OnChanges, OnDestroy {
  @Input() bookId: string | null = null;
  /** Book language ('he' / 'en'). Drives localization AND [dir]. Defaults to Hebrew. */
  @Input() bookLanguage: string | null = null;

  /** The last register the SERVER returned. Never mutated; the rollback target. */
  register: CharacterRegisterDto | null = null;
  /** The rendered working copy. Diverges from `register` only while an optimistic patch is in flight. */
  characters: CharacterRegisterEntryDto[] = [];
  /**
   * Entries the author still treats as characters. A FIELD, not a getter: recomputed by
   * `setCharacters()` every time `characters` is written, never re-filtered on every change-detection
   * pass. Read by the active-rows `@for` in the template.
   */
  activeCharacters: CharacterRegisterEntryDto[] = [];
  /**
   * Entries the author marked as not-a-character. Shown so suppression stays visible and reversible.
   * A FIELD for the same reason as `activeCharacters`; read by the suppressed-rows `@for` and the
   * `suppressedCharacters.length` check in the template.
   */
  suppressedCharacters: CharacterRegisterEntryDto[] = [];

  loading = false;
  loadError = false;
  /** True while a PATCH is in flight. Every edit affordance is disabled meanwhile. */
  saving = false;
  /** True when the last PATCH failed (the edit was NOT saved and has been rolled back). */
  saveError = false;

  /**
   * Set when the author opened the editor and saved without touching anything. A silent no-op would read
   * as "I confirmed this" while the badge still says "guess", and the confirmed-vs-guessed distinction IS
   * the feature. An untouched field is never auto-confirmed, so the hint says nothing was saved and
   * points at the affordance that does confirm it.
   */
  noChangeHint = false;

  /**
   * The entry currently in inline-edit mode, held BY REFERENCE, or null. Not keyed on the NAME: the
   * server collapses duplicate names, but a legacy payload or any future duplicate must degrade, and a
   * name-keyed comparison opens the form on both rows sharing one draft. A reference matches one row.
   * A server answer replaces every entry object, so the form closes when one lands; that is correct,
   * because the row being edited is no longer the row on screen.
   */
  editingEntry: CharacterRegisterEntryDto | null = null;
  genderDraft = '';
  aliasesDraft = '';

  addOpen = false;
  addName = '';
  addGender = '';
  addAliases = '';
  /** True when the add form was submitted with a blank name. */
  addNameError = false;

  readonly genderOptions = GENDER_OPTIONS;

  private loadSub: Subscription | null = null;
  private saveSub: Subscription | null = null;

  constructor(
    private registers: CharacterRegisterService,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['bookId'] || changes['bookLanguage']) {
      this.resetView();
      this.load();
    }
  }

  ngOnDestroy(): void {
    this.loadSub?.unsubscribe();
    this.saveSub?.unsubscribe();
  }

  /** Read the register. Drops a response that arrives after the book changed. */
  load(): void {
    if (!this.bookId) {
      this.register = null;
      this.setCharacters([]);
      return;
    }
    const bookId = this.bookId;
    this.loading = true;
    this.loadError = false;
    this.saveError = false;
    this.loadSub?.unsubscribe();
    // Both handlers below open with `if (this.bookId !== bookId) return;`: an answer is accepted only
    // for the book it was requested for. A book switch through `ngOnChanges` cancels this read before
    // it can answer (`resetView()` unsubscribes), so the guard is defence in depth against any other
    // route to a changed `bookId` with this subscription still live. Covered by the specs named
    // "load next: ..." and "load error: ...", which reproduce that state by assigning `bookId`
    // directly; a spec that switches books through `ngOnChanges` CANNOT reach either guard.
    this.loadSub = this.registers.getRegister(bookId).subscribe({
      next: (dto) => {
        if (this.bookId !== bookId) return;
        this.acceptServerAnswer(dto);
        this.loading = false;
        this.cdr.detectChanges();
      },
      error: () => {
        if (this.bookId !== bookId) return;
        this.loading = false;
        this.loadError = true;
        this.cdr.detectChanges();
      },
    });
  }

  private resetView(): void {
    this.loadSub?.unsubscribe();
    // `loading` is lowered only inside the load's own next/error handlers, which the unsubscribe above
    // destroys before either can fire (and `load()` with a null `bookId` never touches it). So the
    // cancel point lowers it: cancelling the only read means no read is in flight.
    this.loading = false;
    this.saveSub?.unsubscribe();
    this.register = null;
    this.setCharacters([]);
    this.loadError = false;
    this.saveError = false;
    this.saving = false;
    // A hint raised while editing book A must not leak onto book B's freshly loaded register.
    this.noChangeHint = false;
    this.cancelEdit();
    this.closeAdd();
  }

  /**
   * The ONLY way server state enters this component: replace both the truth and the rendered copy.
   * Never merges the client's optimistic guess into the answer.
   */
  private acceptServerAnswer(dto: CharacterRegisterDto): void {
    this.register = dto;
    this.setCharacters((dto.characters ?? []).map((c) => this.cloneEntry(c)));
  }

  private cloneEntry(e: CharacterRegisterEntryDto): CharacterRegisterEntryDto {
    return { ...e, aliases: [...(e.aliases ?? [])] };
  }

  /**
   * The ONE place `characters` is assigned, so `activeCharacters`/`suppressedCharacters` are recomputed
   * with every write instead of each writer having to remember to. Route every writer through here: a
   * `this.characters =` anywhere else leaves the derived lists stale.
   */
  private setCharacters(next: CharacterRegisterEntryDto[]): void {
    this.characters = next;
    this.activeCharacters = next.filter((c) => c.isCharacter);
    this.suppressedCharacters = next.filter((c) => !c.isCharacter);
  }

  /** True when the SERVER says this book's register has never been built (a 200, not a 404). */
  get neverBuilt(): boolean {
    return !this.loading && !this.loadError && !!this.register && !this.register.hasRegister;
  }

  /** True when the register exists but holds nothing. A different statement from `neverBuilt`. */
  get builtButEmpty(): boolean {
    return (
      !this.loading &&
      !this.loadError &&
      !!this.register &&
      this.register.hasRegister &&
      this.characters.length === 0
    );
  }

  /** How many active entries still carry at least one guessed (unconfirmed) editable value. */
  get unconfirmedCount(): number {
    return this.activeCharacters.filter((c) => !c.genderConfirmed || !c.aliasesConfirmed).length;
  }

  /** Localized, timezone-aware "updated ..." for the register stamp (never a raw `| date`). */
  get updatedLabel(): string {
    return formatRelativeTime(this.register?.updatedAt, this.langKey);
  }

  /** The server's coverage block, or null when no register answer is on screen. Never re-derived. */
  get coverage(): CharacterRegisterCoverageDto | null {
    return this.register?.coverage ?? null;
  }

  /**
   * "Chapters reflected in the register: 3 of 40." Rendered only when the book HAS chapters, since
   * "0 of 0" is a count of nothing (that state gets `coverageNoChapters` instead).
   */
  get coverageCountsLabel(): string {
    const c = this.coverage;
    if (!c) return '';
    return this.fill('coverageCounts', { covered: c.coveredChapters, total: c.totalChapters });
  }

  /**
   * The one sentence that says what the numbers mean, one per state, in this order:
   *   - no chapters (`coverageNoChapters`): nothing to reflect yet; the server calls this NOT complete.
   *     Tested FIRST, because this state also has an empty ledger.
   *   - not complete, register exists, ledger empty (covered and stale both 0) (`coveragePreLedger`): a
   *     register built before per-chapter tracking. Without its own sentence the card reads "0 of 80"
   *     above the characters it found. Kept inside the `!isComplete` arm so it can never take the
   *     all-unscannable state, where "counted from here on" is a promise the server cannot keep.
   *   - not complete otherwise (`coverageGrows`): fills in as analyses that read the register run; never
   *     dressed up as nearly done.
   *   - complete, something covered (`coverageComplete`): every chapter that CAN contribute has, up to the
   *     extraction pre-pass's word cap on its current text.
   *   - complete, nothing covered (`coverageNothingToRead`): every chapter is unscannable, so complete
   *     means nothing to read, not a full register.
   * The other combinations cannot occur (`CharacterRegisterCoverage.Summarize`,
   * `CharacterRegisterService.GetAsync`): `isComplete` needs chapters and zero stale, and a never-built
   * register has an empty ledger. Every input is a SERVER field; nothing reads `characters`.
   */
  get coverageStatusLabel(): string {
    const c = this.coverage;
    if (!c) return '';
    if (c.totalChapters === 0) return this.label('coverageNoChapters');
    if (!c.isComplete) {
      const ledgerEmpty = c.coveredChapters === 0 && c.staleChapters === 0;
      return this.register?.hasRegister === true && ledgerEmpty
        ? this.label('coveragePreLedger')
        : this.label('coverageGrows');
    }
    return c.coveredChapters > 0
      ? this.label('coverageComplete')
      : this.label('coverageNothingToRead');
  }

  /** "Chapters changed since they were read: 2." Rendered only when the server reports some. */
  get coverageStaleLabel(): string {
    const c = this.coverage;
    if (!c) return '';
    return this.fill('coverageStale', { stale: c.staleChapters });
  }

  /**
   * "Chapters holding no text to read: 1." Named rather than omitted, so the four buckets visibly add
   * up to the total and an author is never left wondering why the count stopped moving.
   */
  get coverageUnscannableLabel(): string {
    const c = this.coverage;
    if (!c) return '';
    return this.fill('coverageUnscannable', { unscannable: c.unscannableChapters });
  }

  /** Localized, timezone-aware last-scan stamp (the same helper as `updatedLabel`, never `| date`). */
  get coverageLastScannedLabel(): string {
    return formatRelativeTime(this.coverage?.lastScannedAt, this.langKey);
  }

  isEditing(entry: CharacterRegisterEntryDto): boolean {
    return this.editingEntry === entry;
  }

  startEdit(entry: CharacterRegisterEntryDto): void {
    if (this.saving) return;
    this.saveError = false;
    this.noChangeHint = false;
    this.editingEntry = entry;
    this.genderDraft = (entry.gender ?? '').trim();
    this.aliasesDraft = (entry.aliases ?? []).join(', ');
  }

  cancelEdit(): void {
    this.editingEntry = null;
    this.genderDraft = '';
    this.aliasesDraft = '';
  }

  /**
   * Save the inline edit, sending ONLY the fields that actually changed. Omitting an untouched field is
   * not an optimization: on this contract a PRESENT field is also a CONFIRMATION, so sending an
   * unchanged gender back would silently mark a guess as author-blessed.
   */
  saveEdit(entry: CharacterRegisterEntryDto): void {
    if (this.saving) return;
    const index = this.characters.indexOf(entry);
    if (index < 0) return;

    const gender = this.genderDraft.trim();
    const aliases = this.parseAliases(this.aliasesDraft);
    const edit: CharacterRegisterEditDto = { name: entry.name, op: 'upsert' };
    let changed = false;

    if (gender !== (entry.gender ?? '').trim()) {
      edit.gender = gender;
      changed = true;
    }
    if (!this.aliasesEqual(aliases, entry.aliases ?? [])) {
      edit.aliases = aliases;
      changed = true;
    }

    if (!changed) {
      // Deliberately NOT a silent close: see noChangeHint.
      this.noChangeHint = true;
      this.cancelEdit();
      return;
    }

    const patched = this.cloneEntry(entry);
    if (edit.gender !== undefined) {
      patched.gender = edit.gender.length === 0 ? null : edit.gender;
      patched.genderConfirmed = true;
    }
    if (edit.aliases !== undefined) {
      patched.aliases = [...edit.aliases];
      patched.aliasesConfirmed = true;
    }

    this.cancelEdit();
    this.save([edit], index, patched);
  }

  /** Bless the extractor's guessed gender as-is (sends the same value, which CONFIRMS it). */
  confirmGender(entry: CharacterRegisterEntryDto): void {
    const index = this.characters.indexOf(entry);
    if (this.saving || index < 0) return;
    const patched = this.cloneEntry(entry);
    patched.genderConfirmed = true;
    this.save([{ name: entry.name, op: 'upsert', gender: (entry.gender ?? '').trim() }], index, patched);
  }

  /** Bless the extractor's guessed aliases as-is (an empty list is a confirmed empty list). */
  confirmAliases(entry: CharacterRegisterEntryDto): void {
    const index = this.characters.indexOf(entry);
    if (this.saving || index < 0) return;
    const patched = this.cloneEntry(entry);
    patched.aliasesConfirmed = true;
    this.save([{ name: entry.name, op: 'upsert', aliases: [...(entry.aliases ?? [])] }], index, patched);
  }

  /**
   * Mark not-a-character. This is the "remove" action and it is deliberately a SUPPRESSION: only a
   * persisted decision stops a future re-extraction from re-adding the name.
   */
  suppress(entry: CharacterRegisterEntryDto): void {
    const index = this.characters.indexOf(entry);
    if (this.saving || index < 0) return;
    const patched = this.cloneEntry(entry);
    patched.isCharacter = false;
    patched.isCharacterConfirmed = true;
    this.cancelEdit();
    this.save([{ name: entry.name, op: 'suppress' }], index, patched);
  }

  /** The inverse of suppress. */
  restore(entry: CharacterRegisterEntryDto): void {
    const index = this.characters.indexOf(entry);
    if (this.saving || index < 0) return;
    const patched = this.cloneEntry(entry);
    patched.isCharacter = true;
    patched.isCharacterConfirmed = true;
    this.save([{ name: entry.name, op: 'restore' }], index, patched);
  }

  openAdd(): void {
    if (this.saving) return;
    this.addOpen = true;
    this.addNameError = false;
    this.saveError = false;
  }

  closeAdd(): void {
    this.addOpen = false;
    this.addName = '';
    this.addGender = '';
    this.addAliases = '';
    this.addNameError = false;
  }

  /**
   * Add a character. NOT optimistic on purpose: whether this name creates a new entry or matches an
   * existing one through the server's alias fallback is the server's call, and the only honest answer
   * is the register it returns.
   */
  submitAdd(): void {
    if (this.saving) return;
    const name = this.addName.trim();
    if (!name) {
      this.addNameError = true;
      return;
    }
    this.addNameError = false;

    const edit: CharacterRegisterEditDto = { name, op: 'upsert' };
    const gender = this.addGender.trim();
    if (gender) edit.gender = gender;
    const aliases = this.parseAliases(this.addAliases);
    if (aliases.length > 0) edit.aliases = aliases;

    this.save([edit], null, null);
  }

  /**
   * PATCH one batch and reconcile.
   *
   * `optimisticIndex`/`optimisticEntry` are the row-scoped optimistic patch, applied BY INDEX so the
   * client never has to reproduce the server's matching key. Pass nulls for a save whose outcome the
   * client cannot honestly predict (the add path).
   */
  private save(
    edits: CharacterRegisterEditDto[],
    optimisticIndex: number | null,
    optimisticEntry: CharacterRegisterEntryDto | null
  ): void {
    // Re-entrancy backstop for a non-template caller racing two batches: every edit affordance in
    // character-register.component.html carries `[disabled]="saving"`, so a click cannot reach it.
    if (!this.bookId || this.saving) return;
    const bookId = this.bookId;
    /** The exact list to restore if the server rejects the batch (it writes nothing on rejection). */
    const rollback = this.characters;

    if (optimisticIndex !== null && optimisticEntry !== null) {
      const next = this.characters.slice();
      next[optimisticIndex] = optimisticEntry;
      this.setCharacters(next);
    }

    this.saving = true;
    this.saveError = false;
    this.noChangeHint = false;
    this.saveSub?.unsubscribe();
    // Same guard as the load pair, and reached the same way. `save()` never calls `resetView()`, but
    // `resetView()` still unsubscribes `saveSub`, so a book switch through `ngOnChanges` cancels this
    // PATCH rather than letting it answer into the new context. Covered by "save next: ..." and
    // "save error: ...", which assign `bookId` directly while this subscription is live.
    this.saveSub = this.registers.applyEdits(bookId, edits).subscribe({
      next: (dto) => {
        if (this.bookId !== bookId) return;
        // Reconcile: the SERVER's register replaces the working copy outright. Whatever the optimistic
        // patch assumed is discarded, whether it happened to be right or not.
        this.acceptServerAnswer(dto);
        this.saving = false;
        this.saveError = false;
        this.closeAdd();
        this.cdr.detectChanges();
      },
      error: () => {
        if (this.bookId !== bookId) return;
        // The batch wrote NOTHING. Put back exactly what was on screen before the optimistic patch so
        // the author is never left looking at an edit the server rejected.
        this.setCharacters(rollback);
        this.saving = false;
        this.saveError = true;
        this.cdr.detectChanges();
      },
    });
  }

  /** Split the comma-separated alias input. Server-side normalization still applies on top. */
  private parseAliases(raw: string): string[] {
    return raw
      .split(',')
      .map((a) => a.trim())
      .filter((a) => a.length > 0);
  }

  private aliasesEqual(a: string[], b: string[]): boolean {
    if (a.length !== b.length) return false;
    return a.every((v, i) => v === (b[i] ?? '').trim());
  }

  /**
   * The gender values offered for an entry: the standard vocabulary, plus whatever non-standard value
   * is already stored so opening the editor can never silently rewrite it.
   */
  genderChoicesFor(current: string): string[] {
    const value = current.trim();
    if (!value || (GENDER_OPTIONS as readonly string[]).includes(value)) {
      return [...GENDER_OPTIONS];
    }
    return [...GENDER_OPTIONS, value];
  }

  /** Localized gender value (falls back to the raw stored string for a non-standard value). */
  genderLabel(gender: string | null | undefined): string {
    const value = (gender ?? '').trim();
    switch (value) {
      case 'male':
        return this.label('genderMale');
      case 'female':
        return this.label('genderFemale');
      case 'unknown':
        return this.label('genderUnknown');
      case '':
        return this.label('noGender');
      default:
        return value;
    }
  }

  private get language(): string {
    return this.bookLanguage?.trim() || 'he';
  }

  /** Hebrew unless the BOOK is explicitly English (matching every other book-scoped surface). */
  get langKey(): 'he' | 'en' {
    return this.language.toLowerCase().startsWith('en') ? 'en' : 'he';
  }

  /** [dir] follows the book language, not the app chrome. */
  get dir(): 'rtl' | 'ltr' {
    return this.langKey === 'en' ? 'ltr' : 'rtl';
  }

  label(key: CharacterRegisterLabelKey): string {
    return (this.langKey === 'he' ? CHARACTER_REGISTER_LABELS_HE : CHARACTER_REGISTER_LABELS_EN)[key];
  }

  /**
   * Localized label with `{name}` placeholders filled in.
   *
   * The alternative (concatenating a label fragment, a number and a second fragment in the template)
   * fixes ONE word order for every language, which is wrong the moment Hebrew and English disagree
   * about where the number belongs. Keeping the placeholder inside the string lets each language own
   * its own sentence. An unknown placeholder is left standing rather than replaced with "undefined",
   * so a typo shows up as itself; the spec pins he/en placeholder parity.
   */
  private fill(key: CharacterRegisterLabelKey, values: Record<string, number | string>): string {
    return this.label(key).replace(/\{(\w+)\}/g, (token, name: string) =>
      name in values ? String(values[name]) : token
    );
  }
}
