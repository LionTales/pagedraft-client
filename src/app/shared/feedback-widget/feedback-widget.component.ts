import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  HostBinding,
  Input,
  OnChanges,
  OnDestroy,
  SimpleChanges,
  inject,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Subject, takeUntil } from 'rxjs';

import { FeedbackService } from '../../core/services/feedback.service';
import {
  FEEDBACK_AREA_CHAT_ANSWER,
  FEEDBACK_TARGET_CONVERSATION_MESSAGE,
  FEEDBACK_TEXT_MAX,
  FeedbackDto,
  FeedbackVerdict,
} from '../../core/models/feedback';
import { ChatChromeLang } from '../../core/i18n/chat-strings';
import {
  FeedbackStringKey,
  feedbackString,
  noteCounterLabel,
} from '../../core/i18n/feedback-strings';

/**
 * THE VOTE WIDGET: a thumbs pair with an optional note, mounted on Show's answers and built so another
 * mount is one line.
 *
 * A host supplies {@link area}, {@link targetType} and {@link targetId}; everything else a vote needs
 * (voter, route, open book and chapter, UI locale) is assembled by {@link FeedbackService}. No chat
 * vocabulary belongs here: `feedback-widget-mountability.spec.ts` drives a full vote on a dummy target
 * with no chat services in the TestBed.
 *
 * A null/blank {@link targetId} renders NOTHING: an answer whose persistence write faulted has no
 * message id, so a vote on it could never be stored, and the widget is absent rather than dead. The
 * guard lives here so no host has to remember it. A FAILED answer that did persist gets the widget: a
 * thumbs-down on a refusal is signal, so nothing here looks at whether the target succeeded.
 *
 * Optimistic, but it converges to the server; it must never keep a state the server rejected:
 *  1. {@link pending} holds the optimistic value, {@link saved} the SERVER'S answer, and what renders is
 *     `pending ?? saved`, so a revert is the one assignment `pending = undefined`. `undefined` means "no
 *     optimistic value", `null` means "optimistically show NO vote" (a retract in flight).
 *  2. Every failure arm reverts and raises a NON-BLOCKING notice; nothing retries automatically.
 *  3. A GENERATION COUNTER drops stale landings: every action takes `gen = supersede()` and every callback
 *     returns when `gen !== generation`, so a slow up-vote landing after a fast down-vote cannot write the
 *     old verdict over the new one (both are successes, so `pending`/`saved` alone cannot catch it).
 *
 * The thumbs are NEVER disabled while a vote is in flight (a lock would take back what the optimistic
 * update gave), so two requests can be open at once and the counter alone settles the widget on the
 * NEWEST action. The note editor IS locked during its save ({@link savingNote}), so a double press cannot
 * let a second answer decide the field; that lock belongs to the save, so {@link supersede} releases it.
 * Cost: with no stored row yet, pressing the lit thumb cannot retract (no id to delete by) and is a
 * no-op for one round trip.
 *
 * It does NOT read a stored vote back on mount, so a reload shows an unvoted widget. The only reads of
 * stored rows are the flag-gated triage endpoints (the list has no per-target filter, the detail is keyed
 * by feedback id), and neither may be a dependency (`POST`/`DELETE` are ungated so voting works with
 * triage hidden). Re-voting is an upsert on the same key, so nothing duplicates. Closing this needs an
 * ungated read keyed on (target, voter).
 *
 * The host sets its OWN `dir` from {@link lang} and the popover uses logical inline properties, so it
 * opens off the chrome's edge even inside Show's answer bubble, whose `dir` follows the SERVER's answer
 * language.
 */
@Component({
  selector: 'app-feedback-widget',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule],
  templateUrl: './feedback-widget.component.html',
  styleUrl: './feedback-widget.component.scss',
})
export class FeedbackWidgetComponent implements OnChanges, OnDestroy {
  private readonly feedback = inject(FeedbackService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy$ = new Subject<void>();

  /**
   * Process-wide counter, read ONCE per instance in {@link instanceId}'s field initializer. The template
   * sees only the derived string ids, so construction order cannot make an id drift across a render.
   */
  private static nextInstanceId = 0;

  /**
   * This widget's own identity, minted ONCE at construction. A Show transcript mounts one widget per
   * answer, and the browser resolves a `<label for>` to the FIRST element in the document with that id,
   * so a hardcoded id would make every later widget's label focus the first one's textarea. Minted here,
   * not in the template, so no change-detection pass recomputes it.
   */
  private readonly instanceId = FeedbackWidgetComponent.nextInstanceId++;

  /** Stable per-instance id for the note textarea, paired with the label's `for` in the template. */
  readonly noteInputId = `fw-note-input-${this.instanceId}`;

  /** Stable per-instance `name` for the note's ngModel control, for the same reason as {@link noteInputId}. */
  readonly noteInputName = `feedbackNote-${this.instanceId}`;

  /** What part of the product this vote is about. Defaulted to mount #1's value for the common case. */
  @Input() area: string = FEEDBACK_AREA_CHAT_ANSWER;

  /** What {@link targetId} points at. Defaulted to mount #1's value for the same reason. */
  @Input() targetType: string = FEEDBACK_TARGET_CONVERSATION_MESSAGE;

  /**
   * The thing being voted on. NULL OR BLANK RENDERS NOTHING - see the class doc.
   *
   * Not defaulted, deliberately: area and target type have a sensible mount-#1 default, an id never does.
   */
  @Input() targetId: string | null = null;

  /** The chrome language, pushed down by the host so the two can never disagree. */
  @Input() lang: ChatChromeLang = 'he';

  /** The row as the SERVER holds it, or null when the server holds none. */
  saved: FeedbackDto | null = null;

  /**
   * The optimistic verdict in force, or `undefined` when there is none.
   *
   * `null` is a real value here and means "optimistically showing no vote" (a retract in flight). See the
   * class doc for why the two are not collapsed.
   */
  private pending: FeedbackVerdict | null | undefined = undefined;

  /** Which failure to announce, or null. Non-blocking: the widget has already reverted. */
  failure: 'vote' | 'retract' | null = null;

  /** A vote landed. Cleared by the next action, so it reads as a confirmation and not as a state. */
  thanks = false;

  /** The note editor is open. */
  noteOpen = false;

  /**
   * The note being written. Prefilled from the stored note when the editor opens WITH NO LIVE DRAFT
   * already in it - see {@link openNote}. A draft the reader has typed and not yet discarded outranks
   * the stored note on reopen.
   */
  noteDraft = '';

  /**
   * A note save is in flight, which is a different control state from a vote in flight.
   *
   * Read by three template bindings (the textarea, Save and Cancel) and by {@link cancelNote}'s guard, so
   * it locks the whole form. Lowered by the save's own arms AND by {@link supersede}, which is the only
   * thing that can lower it once a newer action has cancelled that save. TRUE means a save is in flight;
   * false does not mean none is, only that none can still decide what this form shows.
   */
  savingNote = false;

  /**
   * The action sequence. Every request captures it and every callback checks it.
   *
   * MONOTONIC AND NEVER RESET WHILE THE COMPONENT LIVES, including across a {@link targetId} change, so a
   * response belonging to the previous target can never be mistaken for a response to the current one.
   */
  private generation = 0;

  /** The note's cap, for the template's counter and its disabled rule. */
  readonly textMax = FEEDBACK_TEXT_MAX;

  /**
   * Direction on the host, from this widget's OWN chrome language, so the popover's placement does not
   * follow the content it is mounted beside (see the class doc for the case on Show).
   */
  @HostBinding('attr.dir')
  get dir(): 'rtl' | 'ltr' {
    return this.lang === 'he' ? 'rtl' : 'ltr';
  }

  /** No target, no widget. The template's single outermost condition. */
  @HostBinding('class.fw-empty')
  get isEmpty(): boolean {
    return !this.hasTarget;
  }

  get hasTarget(): boolean {
    return !!this.targetId?.trim();
  }

  /**
   * Begin a new action and CANCEL every response still in flight: bumping {@link generation} makes each
   * open request's `gen !== this.generation` guard fire. Anything a cancelled request would have lowered
   * must be lowered HERE, because its handlers return above their own lowering line on that very check.
   * {@link savingNote} is such a flag: left alone, the form's disabled bindings and {@link cancelNote}'s
   * guard would strand a dead form reading "saving".
   *
   * One direction only: cancelling a save makes `savingNote` false, but false does not mean no request
   * is open on the wire; its response is dropped by the same guard.
   *
   * The flag is all this owns. The editor and draft belong to the superseding action: {@link vote} keeps
   * the editor OPEN with the draft (a flip keeps the stored note), {@link retract} CLOSES it (the draft
   * survives until its success arm clears it), {@link ngOnChanges} resets both for the new target.
   */
  private supersede(): number {
    this.savingNote = false;
    return ++this.generation;
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (!changes['targetId'] || changes['targetId'].firstChange) return;
    if (changes['targetId'].currentValue === changes['targetId'].previousValue) return;
    // A RECYCLED WIDGET MUST NOT SHOW ANOTHER TARGET'S VOTE: Angular reuses an instance when a host's
    // `track` identity holds while the bound id changes. Superseding keeps a response in flight for the
    // OLD target, or an old note save's lock, from landing on the new one.
    this.supersede();
    this.resetState();
  }

  label(key: FeedbackStringKey): string {
    return feedbackString(this.lang, key);
  }

  /** The counter under the note editor, already filled in. */
  get counterLabel(): string {
    return noteCounterLabel(this.lang, this.noteDraft.length);
  }

  /** What the widget is CURRENTLY showing: the optimistic value if there is one, else the server's. */
  get verdict(): FeedbackVerdict | null {
    if (this.pending !== undefined) return this.pending;
    const stored = this.saved?.verdict;
    return stored === 'up' || stored === 'down' ? stored : null;
  }

  /** Whether the note affordance is on offer: a note belongs to a vote, and a vote has to exist first. */
  get canWriteNote(): boolean {
    return this.verdict !== null;
  }

  /** Whether a note is already stored, which changes the affordance from "add" to "edit". */
  get hasNote(): boolean {
    return !!this.saved?.text?.trim();
  }

  get noteTooLong(): boolean {
    return this.noteDraft.length > this.textMax;
  }

  /**
   * Cast, flip, or RETRACT.
   *
   * PRESSING THE THUMB THAT IS ALREADY LIT RETRACTS, the widget's only removing gesture, so retract
   * needs no separate control. Pressing the other thumb FLIPS and sends NO `text`: absent means "leave
   * the note alone" on the wire, which is how a flip keeps the note. Sending the draft here would
   * overwrite the stored note with whatever sat unsaved in the editor.
   */
  vote(verdict: FeedbackVerdict): void {
    if (!this.hasTarget) return;
    if (this.verdict === verdict) {
      this.retract();
      return;
    }

    this.pending = verdict;
    this.failure = null;
    this.thanks = false;
    // A DOWN-VOTE OPENS THE NOTE IMMEDIATELY, before the round trip, while the reader's reason is fresh.
    // The failure arm closes the editor but keeps the draft, and openNote() never overwrites a live
    // draft, so a vote that did not land costs a second press rather than a retyped paragraph.
    if (verdict === 'down' && !this.noteOpen) this.openNote();

    // This press may supersede a note save, whose own arms can then no longer free the editor, so
    // supersede() does. The editor stays OPEN with the draft in it (see supersede()).
    const gen = this.supersede();
    this.cdr.markForCheck();

    this.feedback
      .vote(this.feedback.buildVote(this.area, this.targetType, this.targetId!, verdict, this.lang))
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: dto => {
          if (gen !== this.generation) return;
          this.saved = dto ?? null;
          this.pending = undefined;
          this.thanks = true;
          this.cdr.markForCheck();
        },
        error: () => {
          if (gen !== this.generation) return;
          // REVERT: dropping the optimistic value falls straight back to whatever the server holds, which
          // is nothing at all on a first vote. No phantom vote survives a refusal.
          this.pending = undefined;
          this.failure = 'vote';
          this.noteOpen = false;
          this.cdr.markForCheck();
        },
      });
  }

  /**
   * Take the vote back. A hard delete server-side: voting again mints a new row.
   *
   * Reached only by pressing the lit thumb, so it is always preceded by a deliberate act on the exact
   * control that shows the state being removed.
   */
  retract(): void {
    if (!this.hasTarget) return;
    const row = this.saved;
    // NO STORED ROW, NO ID TO DELETE BY: the vote that would create it is still in flight. Refused rather
    // than faked, since that vote's own response would set `saved` and relight the thumb. This returns
    // ABOVE supersede(), so it cancels nothing: an open note save keeps its lock and its own arms lower it.
    if (!row?.id) return;

    this.pending = null;
    this.failure = null;
    this.thanks = false;
    // CLOSED: a note belongs to a vote and this removes the vote. A note save superseded by this press is
    // cancelled by supersede() below; the draft outlives the close and the success arm clears it.
    this.noteOpen = false;

    const gen = this.supersede();
    this.cdr.markForCheck();

    this.feedback
      .retract(row.id)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: () => {
          if (gen !== this.generation) return;
          this.saved = null;
          this.pending = undefined;
          this.noteDraft = '';
          // A terminal arm owns `thanks`: vote() and saveNote() set it true because a vote landed to
          // confirm; retract() removed one, so there is nothing to confirm and it stays false explicitly.
          this.thanks = false;
          this.cdr.markForCheck();
        },
        error: () => {
          if (gen !== this.generation) return;
          // Reverts to the stored row, note and all: the server still holds it.
          this.pending = undefined;
          this.failure = 'retract';
          this.cdr.markForCheck();
        },
      });
  }

  /**
   * Open the editor, prefilled from the STORED note so editing is editing and not retyping.
   *
   * ONLY WHEN THERE IS NO LIVE DRAFT. A blank {@link noteDraft} is the sole signal that there is nothing
   * to preserve; an explicit discard (cancelNote()) is the only way a draft is meant to be thrown away.
   * Without this guard, the automatic open on a down-vote pressed again after a failed one would wipe
   * the paragraph the reader just typed.
   */
  openNote(): void {
    if (!this.hasTarget) return;
    this.noteOpen = true;
    if (!this.noteDraft) this.noteDraft = this.saved?.text ?? '';
    this.failure = null;
    this.cdr.markForCheck();
  }

  /** Close without sending. The stored note is untouched, which is what "cancel" has to mean. */
  cancelNote(): void {
    // Refused mid-save, so the reader cannot close a form whose own answer is about to land in it.
    // supersede() lowers the flag the instant that answer can no longer land, so this never traps them.
    if (this.savingNote) return;
    this.noteOpen = false;
    this.noteDraft = '';
    this.cdr.markForCheck();
  }

  /**
   * Save the note, as another POST on the same one-vote key.
   *
   * ONE ENDPOINT FOR BOTH HALVES: the note travels with the verdict it belongs to, so this re-sends the
   * CURRENT verdict rather than inventing a note-only write path. An empty draft is sent as an empty
   * string, not withheld, because empty-after-trim CLEARS the note server-side and a reader who deleted
   * their own words means to delete them.
   */
  saveNote(): void {
    const verdict = this.verdict;
    if (!this.hasTarget || !verdict || this.savingNote || this.noteTooLong) return;

    // SUPERSEDE FIRST, THEN RAISE THE FLAG: supersede() lowers `savingNote`. Every action goes through
    // that one door, so a flag added to it later is lowered for this caller too.
    const gen = this.supersede();
    this.savingNote = true;
    this.failure = null;
    this.cdr.markForCheck();

    const text = this.noteDraft;
    this.feedback
      .vote(this.feedback.buildVote(this.area, this.targetType, this.targetId!, verdict, this.lang, text))
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: dto => {
          if (gen !== this.generation) return;
          this.saved = dto ?? null;
          this.pending = undefined;
          this.savingNote = false;
          this.noteOpen = false;
          this.thanks = true;
          this.cdr.markForCheck();
        },
        error: () => {
          if (gen !== this.generation) return;
          // REVERT here too: a down-vote opens the editor while its vote is still on the wire, so a fast
          // save SUPERSEDES that vote, whose arms then cannot clear `pending`. Without this the thumb stays
          // lit for a vote the server never accepted, and retract cannot remove it (no row id).
          // supersede() cannot own this: vote() sets `pending` and then supersedes. All six arms clear it.
          this.pending = undefined;
          this.savingNote = false;
          this.failure = 'vote';

          // The editor stays exactly as long as a vote under it exists. A stored vote survives the clear
          // above (`verdict` falls back to `saved.verdict`), so Save still works and the paragraph stays.
          // With none (`verdict` null), `saveNote`'s `!verdict` guard would make an enabled-looking Save
          // dead, so it closes; the draft outlives the close (only cancelNote() and the success arm clear
          // `noteDraft`), so a thumb press reopens it with the paragraph still there.
          if (this.verdict === null) this.noteOpen = false;
          this.cdr.markForCheck();
        },
      });
  }

  private resetState(): void {
    this.saved = null;
    this.pending = undefined;
    this.failure = null;
    this.thanks = false;
    this.noteOpen = false;
    this.noteDraft = '';
    this.savingNote = false;
    this.cdr.markForCheck();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }
}
