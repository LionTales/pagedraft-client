import { DOCUMENT } from '@angular/common';
import {
  AfterViewChecked,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  HostBinding,
  Input,
  OnChanges,
  OnDestroy,
  Output,
  SimpleChanges,
  ViewChild,
  inject,
} from '@angular/core';
import { Observable, Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';

import { applyBackgroundInert, containFocusWithin, focusablesWithin } from './modal-a11y';
import { ANALYSIS_TYPE_LABELS } from '../../core/models/analysis';
import { formatEtaLabel, runChromeLang, runString } from '../../core/i18n/run-strings';
import { estimateRemainingMs } from '../../core/utils/chunk-eta';
import { AnalysisRunEvent, assertUnhandledRunEvent } from '../../core/services/analysis-run-orchestration.service';
import {
  JobRegistryService,
  JobStatus,
  TerminalStatus,
  TrackedJob,
  isTerminal,
  showsChunkCounts,
} from '../../core/services/job-registry.service';

// The label maps are BOOK-scoped chrome: they follow the book language, not the app language. Exported
// for the label-parity specs (identical key sets, no em-dash in any value).
/** Closed union of every label key this dialog looks up. A typo'd key is a compile error. */
export type RunDialogLabelKey =
  | 'dialogAria'
  | 'analysis'
  | 'starting'
  | 'minimize'
  | 'close'
  | 'keepsRunning'
  | 'keepsRunningWhileOpen'
  | 'running'
  | 'pending'
  | 'succeeded'
  | 'failed'
  | 'canceled';

// DRAFT he - needs native review
export const RUN_DIALOG_LABELS_HE: Record<RunDialogLabelKey, string> = {
  dialogAria:  'התקדמות ניתוח',              // DRAFT he - needs native review (aria-label)
  analysis:    'ניתוח',                      // DRAFT he - needs native review (title fallback)
  starting:    'מתחיל...',                   // DRAFT he - needs native review
  minimize:    'מזעור',                      // DRAFT he - needs native review
  close:       'סגירה',                      // DRAFT he - needs native review
  keepsRunning: 'הפעולה תמשיך לרוץ ברקע',    // DRAFT he - needs native review
  keepsRunningWhileOpen: 'הפעולה תמשיך לרוץ כל עוד חלונית הניתוח פתוחה', // DRAFT he - needs native review
  // status pills (same vocabulary as the Activity Center)
  running:     'בריצה',                      // DRAFT he - needs native review
  pending:     'ממתין',                      // DRAFT he - needs native review
  succeeded:   'הסתיים',                     // DRAFT he - needs native review
  failed:      'נכשל',                       // DRAFT he - needs native review
  canceled:    'בוטל',                       // DRAFT he - needs native review
};

export const RUN_DIALOG_LABELS_EN: Record<RunDialogLabelKey, string> = {
  dialogAria:  'Analysis progress',
  analysis:    'Analysis',
  starting:    'Starting...',
  minimize:    'Minimize',
  close:       'Close',
  keepsRunning: 'This keeps running in the background',
  keepsRunningWhileOpen: 'This keeps running while the analysis panel stays open',
  running:     'Running',
  pending:     'Pending',
  succeeded:   'Done',
  failed:      'Failed',
  canceled:    'Canceled',
};

/** The subset of {@link RunDialogLabelKey} that denotes a run status (vs. static chrome copy). */
export type RunDialogStatusKey = TerminalStatus | 'running' | 'pending';

/** Status pill colour class mapping (mirrors the Activity Center's row pills). */
const STATUS_CLASS: Record<RunDialogStatusKey, string> = {
  running:   'status-running',
  pending:   'status-pending',
  succeeded: 'status-done',
  failed:    'status-failed',
  canceled:  'status-canceled',
};

/**
 * The dialog's state machine.
 *  - `hidden`    : not open.
 *  - `starting`  : (a) open, no registry-tracked job yet. Indeterminate, NO minimize: a run with no
 *                  registry entry has no Activity Center row to be minimized into (the full argument
 *                  is on `AnalysisRunDialogComponent.minimize`). A labelled CLOSE dismisses instead,
 *                  without emitting `minimizeRequested`.
 *  - `tracked`   : (b) a registry-tracked, non-terminal job drives the view. Minimize available.
 *  - `terminal`  : (c) the run is over. No minimize, but a labelled CLOSE: (a) and (b) resolve on their
 *                  own while (c) persists until dismissed, so a bare glyph would be an undiscovered
 *                  escape. No hint: both hints promise a live run.
 */
export type RunDialogState = 'hidden' | 'starting' | 'tracked' | 'terminal';

/**
 * Payload of the minimize gesture. `originRect` is the LIVE bounding rect of the dialog card at the
 * moment of the gesture, so the minimize flight can be computed from real geometry instead of a
 * hardcoded physical corner (its target, the app dock's `.dock-launcher`, sits at `inset-inline-start`,
 * which FLIPS between RTL and LTR).
 */
export interface RunDialogMinimizeEvent {
  jobId: string;
  originRect: DOMRect | null;
}

/**
 * The analysis run-progress dialog: a VIEW over {@link JobRegistryService}. It runs no poller, no
 * `track()` call and no clock of its own: once a run is registry-tracked, percent and counts come from
 * `jobById$(jobId)` and nowhere else. It never auto-fails a run.
 *
 * `jobId` is captured ONLY from `'job-started'`. The sync response's `result.jobId` is IGNORED and never
 * tracked in the registry: that run has already finished, and `sync-result` itself latches (c).
 *
 *   state = !open -> hidden | terminal latched -> (c) | registryOwnsRun -> (b) | otherwise (a)
 *
 * `(a) -> (c)` fires off the run stream's result, `error` and `run-finished` events while not in (b);
 * `(b) -> (c)` only off `jobById$`. Terminal latches once per run, except the start budget's expiry for a
 * run that never answers (an `'error'` with `startBudgetExpired`), which this run's own late outcome may
 * retract ({@link supersedesExpiredStartBudget}). Closing never cancels a run: no cancel endpoint exists.
 * The dialog is MODAL while the run is live ((a), (b)) and a dismissible notice at (c):
 * `docs/FRONTEND_ARCHITECTURE_NOTES.md`, "The run dialog is modal only while the run is LIVE". The host
 * passes a HOT event stream (subscribing to the cold run observable would
 * re-issue the HTTP request) and binds `[(open)]`; a false -> true `open` is the run boundary that resets
 * state. No em-dash in any user-facing string.
 */
@Component({
  selector: 'app-analysis-run-dialog',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (state !== 'hidden') {
      <!-- The scrim is a SIBLING of the centering container (the pw-modal structure), and it exists
           ONLY while the run is live: this block REMOVES the element at the (b) -> (c) transition
           rather than fading it out, so nothing invisible is left eating pointer events. -->
      @if (isModal) {
        <div class="rd-backdrop" aria-hidden="true" (click)="onBackdropClick()"></div>
      }

      <div
        #overlay
        class="rd-overlay"
        role="dialog"
        [attr.aria-modal]="isModal ? 'true' : 'false'"
        tabindex="-1"
        (keydown.escape)="dismiss()"
        (keydown.tab)="onTab($event, false)"
        (keydown.shift.tab)="onTab($event, true)"
        [attr.aria-label]="title + ' · ' + label('dialogAria')">
        <div
          #card
          class="rd-card">

          <div class="rd-header">
            @if (scopeLabel; as scope) {
              <span class="rd-scope">{{ scope }}</span>
            }
            <span class="rd-title">{{ title }}</span>
            <span class="rd-status-pill" [class]="'rd-status-pill ' + statusClass">{{ statusLabel }}</span>
            <!-- The glyph control keeps its accessible name AND now carries a title attribute, so the
                 escape is discoverable by hover as well as by screen reader. It is no longer the ONLY
                 escape in state (a): see the labelled control in the actions row below. -->
            <button
              class="rd-dismiss"
              type="button"
              [attr.aria-label]="dismissLabel"
              [attr.title]="dismissLabel"
              (click)="dismiss()">&#x2715;</button>
          </div>

          <!-- Progress. THREE cases, because a null percent means two different things (c05):
               1. a KNOWN percent -> determinate: aria-valuenow/valuemin/valuemax plus a numeric readout.
                  Identical markup on all three surfaces; three-surface-parity.spec.ts pins it.
               2. no percent and the run is OVER (state (c)) -> an INERT bar. See the comment below.
               3. no percent and the run is still GOING (states (a)/(b)) -> the indeterminate pulse, with
                  the aria value attrs omitted so no ambiguous aria-valuenow="null" is emitted.
               Cases 2 and 3 used to be one branch, so a terminal card whose percent was never learned
               (an 'error' terminal, or c01's 'run-finished' -> canceled, or a registry 'failed' with no
               percent) pulsed an infinite CSS keyframe animation next to its own "Failed"/"Canceled"
               pill. The animation is keyed on the STATE MACHINE now, not on percent nullity; the percent
               getter itself is unchanged (d1 item 6 depends on it exactly as it is). -->
          @if (percent !== null) {
            <div class="rd-progress-row">
              <div class="rd-progress-track" role="progressbar"
                [attr.aria-valuenow]="percent"
                aria-valuemin="0"
                aria-valuemax="100">
                <div class="rd-progress-fill rd-progress-fill--det" [style.width.%]="percent"></div>
              </div>
              <span class="rd-progress-percent" aria-hidden="true">{{ percent }}%</span>
            </div>
          } @else if (state === 'terminal') {
            <!-- ARIA DECISION (c05): a finished run with no known percent is NOT a progressbar, so this
                 branch drops role="progressbar" entirely rather than merely dropping the animation.
                 ARIA defines a progressbar with no aria-valuenow as an INDETERMINATE one, i.e. "a task is
                 in progress, amount unknown" - a screen reader would announce a live task on a card whose
                 own status pill says the run is over, and it would announce it BEFORE the pill. Nothing is
                 lost by removing it: the outcome is already carried by the localized status pill and by
                 the .rd-message paragraph, which is role="status" aria-live="polite". The empty track is
                 kept purely so the card does not jump when a run latches terminal while the user is
                 looking at it, and it is aria-hidden because it now carries no information at all.
                 NOTE the asymmetry with case 1: a terminal run that DOES know its percent (succeeded at
                 100%, or a failed run holding its last known 60%) keeps the full progressbar contract,
                 because that number is real and the three-surface aria parity is pinned on it. -->
            <div class="rd-progress-track rd-progress-track--ended" aria-hidden="true"></div>
          } @else {
            <div class="rd-progress-track" role="progressbar">
              <div class="rd-progress-fill rd-progress-fill--indet"></div>
            </div>
          }

          <p class="rd-message" role="status" aria-live="polite">{{ message }}</p>

          <!-- c04: the approximate time remaining. Rendered ONLY when the estimator has a basis for one
               (see estimateRemainingMs in core/utils/chunk-eta.ts), so it appears mid-run rather than at
               "0 of 10" and is gone again at the terminal. Deliberately NOT a live region: .rd-message
               above already is one, and a second polite region revising itself on every chunk would
               talk over it. -->
          @if (etaLabel; as eta) {
            <p class="rd-eta">{{ eta }}</p>
          }

          @if (canMinimize) {
            <div class="rd-actions">
              <button class="rd-minimize" type="button" (click)="minimize()">
                {{ label('minimize') }}
              </button>
              <span class="rd-hint">{{ label('keepsRunning') }}</span>
            </div>
          } @else if (state === 'starting') {
            <!-- THE ROW HAS ONE BRANCH PER VISIBLE STATE, and that is the invariant to preserve: every
                 state the user can be left in puts a LABELLED control in this slot. (b) minimize, (a)
                 close, (c) close. A state with no branch here has only the header glyph, which is the
                 defect P1-1 recorded against (c).

                 c01 (run-dialog-starting-state-escape): state (a) is the ONE modal state with neither
                 progress nor a minimize control, and the user who sat behind it reported "no button to
                 dismiss" while the header's bare glyph control was on screen the whole time. An icon
                 with an accessible name is not a discoverable escape for a sighted user, so state (a)
                 gets a real labelled control in the same row minimize occupies in (b).

                 It says CLOSE, not "minimize", and that is deliberate rather than cosmetic: nothing is
                 registry-tracked yet, so there is no Activity Center row to hand the run to and no
                 destination for the fly-to-bell flight. It emits no minimizeRequested, which keeps that
                 output's docblock promise ("fires ONLY from state (b), so a listener can assume a live
                 tracked job") true. c02 re-examined that choice against the user's "even with only 1
                 chunk, the user could minimize the popup" and KEPT it; see the c02 note below.

                 c02 replaced the hint. It used to reuse state (b)'s keepsRunning ("this keeps running
                 in the background"), which state (a) could not keep: on the SYNC route the run lived in
                 an HTTP subscription the analysis PANEL owned, and AnalysisPanelComponent.ngOnDestroy
                 unsubscribed it (emitting run-finished), so leaving the editor or switching the
                 Edit-help sub-tab CANCELLED the run. Telling the user "keeps running in the background"
                 right as we invite them to close the card is exactly the promise that gets broken. The
                 state-(a) wording is the weaker, always-true statement instead; the moment the run turns
                 out to be async the card moves to (b) and shows the stronger one.

                 a1 removed the cancellation (AnalysisRunOrchestrationService owns the subscription now),
                 so the weaker string is no longer the strongest TRUE one here. It is KEPT anyway and the
                 stronger one is not promoted: keepsRunning promises the Activity Center will carry the
                 run, and a sync run still has no row there and no way to be reattached, so it would be a
                 different broken promise. Revisit only with a surface behind it. -->
            <div class="rd-actions">
              <button class="rd-close" type="button" (click)="dismiss()">
                {{ label('close') }}
              </button>
              <span class="rd-hint">{{ label('keepsRunningWhileOpen') }}</span>
            </div>
          } @else if (state === 'terminal') {
            <!-- P1-1: state (c) gets the SAME labelled escape, for the same reason (a) got it. It used
                 to render no actions row at all, so the header's bare glyph was the only way out - the
                 exact affordance c01 declared insufficient above, in the state that needs it MOST:
                 (a) and (b) resolve on their own, while (c) persists until dismissed, so an
                 undiscovered glyph leaves a card over the editor indefinitely. The expiry copy c01
                 itself wrote ends "close this window" (סגרו את החלון), next to no close control.

                 NO hint element here, and that is deliberate rather than an omission: both hint
                 strings are promises about a LIVE run (keepsRunning in (b), the weaker
                 keepsRunningWhileOpen in (a)), and in (c) the run is over, so either one would be
                 false. There is nothing left to promise, so nothing is said. -->
            <div class="rd-actions">
              <button class="rd-close" type="button" (click)="dismiss()">
                {{ label('close') }}
              </button>
            </div>
          }
        </div>
      </div>
    }
  `,
  styleUrl: './analysis-run-dialog.component.scss',
})
export class AnalysisRunDialogComponent implements OnChanges, AfterViewChecked, OnDestroy {
  private readonly registry = inject(JobRegistryService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly doc = inject(DOCUMENT);
  /** The component host. It is the boundary of "the dialog" for the background-inert walk. */
  private readonly hostRef = inject<ElementRef<HTMLElement>>(ElementRef);

  /**
   * Whether the dialog is showing. Intended to be bound two-way (`[(open)]`): the dialog sets it false
   * when dismissed/minimized. A false -> true transition is the RUN BOUNDARY and resets all state.
   */
  @Input() open = false;

  /**
   * HOT stream of the run's events, pushed by the host. Must not be the cold orchestration observable
   * (subscribing to that would start a second HTTP run).
   */
  @Input() runEvents: Observable<AnalysisRunEvent> | null = null;

  /** The analysis type being run; titles state (a), before a tracked job supplies its own title. */
  @Input() analysisType = '';

  /** Book language. This dialog is BOOK-scoped chrome, unlike the app-level Activity Center. */
  @Input() bookLanguage: string | null = null;

  @Output() openChange = new EventEmitter<boolean>();

  /**
   * The minimize gesture. Fires ONLY from state (b), so a listener can assume a live tracked job.
   *
   * The promise is load-bearing: the one consumer, `EditorPageComponent.onRunDialogMinimize`, calls
   * `flyToActivityCenter(event.originRect)` UNCONDITIONALLY, and `resolveMinimizeTarget` falls back to a
   * computed corner when the launcher cannot be measured, so an emit with no tracked job would animate
   * the card into an empty corner with nothing behind `event.jobId`. A state-(a) close dismisses without
   * emitting; see {@link minimize} for why a sync run is not made trackable to earn the gesture.
   */
  @Output() minimizeRequested = new EventEmitter<RunDialogMinimizeEvent>();

  @ViewChild('card') private cardRef?: ElementRef<HTMLElement>;

  /** The centering/overlay container: it carries the dialog role, the aria attrs and the key bindings. */
  @ViewChild('overlay') private overlayRef?: ElementRef<HTMLElement>;

  /**
   * Whether the modal side effects are CURRENTLY engaged. Deliberately a separate field from the
   * derived {@link isModal}: `isModal` says what the state machine WANTS, this says what has actually
   * been done to the DOM, and reconciling the two in one place ({@link syncModality}) is what makes the
   * release fire at the `(b) -> (c)` transition and not only on dismiss.
   */
  private modalActive = false;

  /** What held focus when the modal engaged. Restored when it drops, whichever way it drops. */
  private previouslyFocused: HTMLElement | null = null;

  /** Undo for {@link applyBackgroundInert}. Non-null exactly while {@link modalActive} is true. */
  private releaseInert: (() => void) | null = null;

  /**
   * Undo for {@link containFocusWithin}. Non-null exactly while {@link modalActive} is true, and
   * released FIRST inside {@link releaseModality} so it cannot fight the focus restore that follows it.
   */
  private releaseFocusContainment: (() => void) | null = null;

  /** OUTER teardown: everything this run subscribed to. Fired at every run boundary; also on destroy. */
  private runStop$ = new Subject<void>();

  /**
   * INNER teardown, nested inside {@link runStop$}: the CURRENT tracked job's subscription alone.
   * Fired before attaching to a different job, so exactly one `jobById$` subscription is ever live and a
   * late emission for a SUPERSEDED job cannot overwrite the current one's progress. The run boundary
   * still tears everything down through `runStop$`; this only adds supersession within a run.
   */
  private jobStop$ = new Subject<void>();

  /** The ONLY trackable job id, captured from `'job-started'`. Never from `sync-result.jobId`. */
  private jobId: string | null = null;
  private trackedJob: TrackedJob | null = null;
  /**
   * Latched ONCE per run, except that a start-budget expiry can be retracted (see
   * {@link supersedesExpiredStartBudget}). Its presence is state (c).
   */
  private terminal: { status: TerminalStatus; message: string; percent: number | null } | null = null;
  /**
   * Is the CURRENT `terminal` the provisional one composed by the start-budget expiry?
   *
   * True only while a `startBudgetExpired` error is the latched terminal; it is what
   * {@link supersedesExpiredStartBudget} reads to let this run's own late result retract it. Kept as a
   * separate field rather than a `TerminalStatus` member because every surface that renders the terminal
   * must keep treating this as an ordinary `'failed'` - the run really has failed as far as the user is
   * concerned until, and unless, a result actually arrives.
   */
  private terminalIsExpiredStartBudget = false;
  /** State-(a) message, from the raw `'status'` events only. */
  private statusMessage = '';

  /**
   * Book-scoped chrome language ('he' default, 'en' for an English book). Delegates to `runChromeLang`,
   * the one rule the panel and the orchestration service also use, so the service composing the
   * sentences this component RENDERS cannot pick a different language for the same book.
   */
  get chromeLang(): 'he' | 'en' {
    return runChromeLang(this.bookLanguage);
  }

  @HostBinding('attr.dir')
  get dir(): 'rtl' | 'ltr' {
    return this.chromeLang === 'he' ? 'rtl' : 'ltr';
  }

  label(key: RunDialogLabelKey): string {
    const map = this.chromeLang === 'he' ? RUN_DIALOG_LABELS_HE : RUN_DIALOG_LABELS_EN;
    return map[key];
  }

  ngOnChanges(changes: SimpleChanges): void {
    const openedNow = !!changes['open'] && this.open === true && changes['open'].previousValue !== true;
    const eventsChanged = !!changes['runEvents'];
    if (openedNow || (eventsChanged && this.open)) {
      // One reset even when both land in the same tick (the first binding pass does exactly that).
      this.resetRun();
      return;
    }
    if (changes['open'] && this.open === false) {
      // The HOST closed us (the editor's per-context reconcile does exactly this on a book change).
      // Release synchronously rather than waiting for the next view check: `syncModality` is the
      // backstop for the transition no gesture drives ((b) -> (c)), not the primary path for a close.
      this.releaseModality();
      this.runStop$.next();
    }
  }

  /**
   * The ONE place the DOM-level modal side effects are reconciled with the state machine.
   *
   * Here rather than in the handlers that change the state, because the overlay element has to EXIST
   * before focus can move into it, and because `(b) -> (c)`, where the modality drops, is driven by a
   * registry emission, not a user gesture. One path for engage and release, so neither is forgotten.
   *
   * It never writes a bound field, so it cannot raise `ExpressionChangedAfterItHasBeenChecked`.
   */
  ngAfterViewChecked(): void {
    this.syncModality();
  }

  ngOnDestroy(): void {
    // A component torn down while modal must not leave the app inert. Nothing else runs after this.
    this.releaseModality();
    this.jobStop$.next();
    this.jobStop$.complete();
    this.runStop$.next();
    this.runStop$.complete();
  }

  get state(): RunDialogState {
    if (!this.open) return 'hidden';
    if (this.terminal) return 'terminal';
    if (this.registryOwnsRun) return 'tracked';
    return 'starting';
  }

  /**
   * Is this run OWNED by the registry, i.e. genuinely in state (b)?
   *
   * The ONE predicate behind the `'tracked'` arm of {@link state} and the fence on every `(a) -> (c)` arm
   * in {@link onRunEvent}. Not "an id was captured": `'job-started'` reaches this dialog whether or not
   * `AnalysisRunOrchestrationService.publishJobToRegistry` published the job (it declines without a
   * bookId), and an id with no registry row is state (a) with the start budget already cancelled, so
   * only the run's own stream can still resolve the card. "(b) -> (c) is the registry's call alone" is
   * what this tests. Both conjuncts are kept (`trackedJob !== null` alone is equivalent today) so this
   * stays the definition of state (b) if `trackedJob`'s writers change.
   */
  private get registryOwnsRun(): boolean {
    return this.jobId !== null && this.trackedJob !== null;
  }

  /**
   * Whether the dialog is BLOCKING: true in states (a) and (b), false in (c) and while hidden. A
   * projection of {@link state}, deliberately with no second notion of "the run is over".
   */
  get isModal(): boolean {
    const state = this.state;
    return state === 'starting' || state === 'tracked';
  }

  /** Minimize is a property of state (b) itself: tracked implies minimizable, percent or not. */
  get canMinimize(): boolean {
    return this.state === 'tracked' && this.jobId !== null;
  }

  /** 0-100 or null (indeterminate). Never derived here: it is the registry's clamped value. */
  get percent(): number | null {
    if (this.terminal) return this.terminal.percent;
    if (this.state === 'tracked') return this.trackedJob?.percent ?? null;
    return null;
  }

  /**
   * The tracked job's scope label (e.g. 'פרק' / 'סצנה'), already localized by its producer
   * - no i18n strings here. `null` in state (a), where there is no tracked job yet, and on an
   * (a) -> (c) run that never tracked one; renders in (b) AND (c), since `trackedJob` stays populated
   * once a tracked job latched terminal.
   */
  get scopeLabel(): string | null {
    return this.trackedJob?.scopeLabel ?? null;
  }

  /** Title: the tracked job's own book-language title once tracked, else the run's analysis type. */
  get title(): string {
    const job = this.trackedJob;
    if (job) {
      return this.chromeLang === 'he' ? (job.titleHe || job.titleEn) : (job.titleEn || job.titleHe);
    }
    const type = (this.analysisType ?? '').trim();
    return (type && ANALYSIS_TYPE_LABELS[this.chromeLang][type]) || this.label('analysis');
  }

  /**
   * Message. In (a) the raw `'status'` text is the only source there is (composed by
   * `AnalysisRunOrchestrationService` in this book's language). From (b) on, the message is COMPOSED
   * HERE from the tracked job's STATUS, by {@link runDetail}. Never render `job.message`: it is the
   * backend's raw English prose (`Running chunk 2/10`), which is not chrome and would sit inside RTL
   * Hebrew chrome.
   *
   * `terminal.message`, when set, wins: that path carries a CLIENT-composed localized sentence,
   * or a `{ error }` body the API deliberately sent to explain a rejection. A registry terminal
   * ((b) -> (c)) latches an EMPTY message on purpose (see `attachToJob`) so this composes instead.
   */
  get message(): string {
    if (this.terminal) return this.terminal.message || this.runDetail(this.terminal.status);
    if (this.state === 'tracked') return this.runDetail(this.trackedJob?.status ?? 'running');
    return this.statusMessage || this.label('starting');
  }

  /**
   * The localized detail sentence for a job in a given status, composed from STRUCTURED state, never
   * from server prose (see `core/i18n/run-strings.ts`). A RUNNING job with known counts says
   * "{type}: 3 of 10 completed" through `progressCompleted`, not a near-synonym key: one wording per fact.
   *
   * The counts come off {@link chunkCounts}, i.e. off the registry, the same owner as the percent.
   * Nothing here derives, remembers or adjusts a number.
   */
  private runDetail(status: JobStatus): string {
    const lang = this.chromeLang;
    const type = this.title;
    switch (status) {
      case 'succeeded': return runString(lang, 'runSucceeded', { type });
      case 'failed':    return runString(lang, 'runFailed', { type });
      case 'canceled':  return runString(lang, 'runCanceled', { type });
      case 'pending':   return runString(lang, 'progressPreparing', { type });
      case 'running': {
        const counts = this.chunkCounts;
        return counts
          ? runString(lang, 'progressCompleted', { type, completed: counts.completed, total: counts.total })
          : runString(lang, 'progressRunning', { type });
      }
    }
  }

  /**
   * The tracked job's REAL chunk counts, or null when this run has no counts to show. Straight off
   * `TrackedJob`; the in-page indicator and the Activity Center row read the SAME two fields, which is
   * what `three-surface-parity.spec.ts` pins.
   *
   * Whether counts show at all is the registry's {@link showsChunkCounts}, never a local
   * `totalChunks !== null`: it also excludes a KIND whose denominator is not a legible unit (`review`),
   * and all three surfaces must ask that ONE predicate.
   */
  get chunkCounts(): { completed: number; total: number } | null {
    const job = this.trackedJob;
    if (!showsChunkCounts(job)) return null;
    return { completed: job!.completedChunks ?? 0, total: job!.totalChunks! };
  }

  /**
   * The approximate time remaining, or null when there is no basis for one.
   *
   * State (b) ONLY. In (a) nothing is tracked; in (c) a FAILED run can latch with chunks still
   * outstanding, and "Failed" above "about 4 minutes remaining" is absurd: the state gate rules that out,
   * not the estimator. Everything the estimate reads is registry state, the clock included, so
   * re-opening the dialog mid-run cannot restart it.
   */
  get etaLabel(): string | null {
    if (this.state !== 'tracked') return null;
    const job = this.trackedJob;
    if (!job) return null;
    const remainingMs = estimateRemainingMs({
      completedChunks: job.completedChunks,
      totalChunks: job.totalChunks,
      clock: job.chunkClock,
    });
    return remainingMs === null ? null : formatEtaLabel(this.chromeLang, remainingMs);
  }

  get statusLabel(): string {
    return this.label(this.statusKey);
  }

  get statusClass(): string {
    return STATUS_CLASS[this.statusKey];
  }

  /**
   * The dismiss control never lies about what it does: it is a minimize while a job is tracked.
   *
   * This names the header's `✕` (as both `aria-label` and `title`). In states (a) and (c) it resolves to
   * "close" and is never the only escape: the actions row renders a labelled close in both, because an
   * accessible name is not a discoverable affordance. Two controls named "Close" in one dialog are
   * REDUNDANT, not ambiguous: both invoke {@link dismiss}.
   */
  get dismissLabel(): string {
    return this.canMinimize ? this.label('minimize') : this.label('close');
  }

  private get statusKey(): RunDialogStatusKey {
    if (this.terminal) return this.terminal.status;
    if (this.state === 'tracked') return this.trackedJob?.status ?? 'running';
    return 'pending';
  }

  /**
   * Minimize: the job keeps running and stays visible in the Activity Center. Emits the geometry seam
   * BEFORE hiding, so the animation owner still has a live card to measure.
   *
   * A SYNC run cannot minimize, and tracking it behind a client-minted id to earn the gesture is
   * rejected: it dies with a reload (an in-flight XHR) while the Activity Center promises survival; it
   * persists with a NULL JobId, so `getActiveAnalysisJobs` can never reattach it; and `track()` would
   * poll an id the server never minted, 404 and finalize the run as 'failed'. So `minimizeRequested`
   * fires only from here, only in state (b). The full argument is in
   * `docs/FRONTEND_ARCHITECTURE_NOTES.md`, "The run dialog is modal only while the run is LIVE".
   */
  minimize(): void {
    if (!this.canMinimize || this.jobId === null) return;
    // Measure BEFORE anything moves: the card's LIVE rect, wherever the card is. `minimize-flight.ts`
    // computes a physical delta between two MEASURED points and hardcodes neither.
    const originRect = this.cardRef?.nativeElement.getBoundingClientRect() ?? null;
    // Drop the modality BEFORE the flight, not with the card: the ghost animates over a page that is
    // already usable, and the background is never inert for a card that is on its way out.
    this.releaseModality();
    this.minimizeRequested.emit({ jobId: this.jobId, originRect });
    this.setOpen(false);
  }

  /**
   * Close. For a tracked job this IS minimize; otherwise a plain dismiss. Never cancels the run.
   *
   * The four escapes in state (a) (the header glyph, the labelled close, Escape and the backdrop click)
   * all land here, which is why the log below is here and not on one button.
   */
  dismiss(): void {
    if (this.canMinimize) {
      this.minimize();
      return;
    }
    // Closing in state (a) leaves a LIVE run with no surface of its own (nothing is registry-tracked, so
    // no Activity Center row and no in-page indicator), so a "my analysis vanished" report would find
    // nothing failed and nothing logged. Record it: no ids and no document text.
    if (this.state === 'starting') {
      console.info('[AnalysisRun] run card closed while starting: the run continues with no card', {
        analysisType: this.analysisType,
      });
    }
    this.setOpen(false);
  }

  /**
   * Backdrop click. The backdrop exists only while the dialog is modal, and a click on it DISMISSES.
   *
   * Safe because dismissal is non-destructive in every state: in (b) it is a MINIMIZE and the job keeps
   * running (there is no cancel endpoint), and in (a) this dialog does not own the run's subscription.
   * A scrim that ignored the click would look interactive and silently do nothing.
   */
  onBackdropClick(): void {
    this.dismiss();
  }

  /**
   * The focus TRAP, bound on the overlay container as `(keydown.tab)` / `(keydown.shift.tab)`.
   *
   * Active only while {@link modalActive}: in state (c) the modality is gone, so Tab must be allowed to
   * leave the card and reach the page again.
   *
   * `inert` on the background already stops focus from landing there in browsers that implement it;
   * this cycle is what contains the keyboard everywhere else, and it is also what makes Tab WRAP rather
   * than escaping into the browser chrome.
   */
  onTab(event: Event, backwards: boolean): void {
    if (!this.modalActive) return;
    const card = this.cardRef?.nativeElement;
    const overlay = this.overlayRef?.nativeElement;
    if (!card || !overlay) return;

    const focusables = focusablesWithin(card);
    if (focusables.length === 0) {
      // Nothing to cycle through; keep focus on the container rather than letting it leave.
      event.preventDefault();
      overlay.focus();
      return;
    }

    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = this.doc.activeElement;
    const inside = active instanceof HTMLElement && card.contains(active);

    if (backwards ? (!inside || active === first) : (!inside || active === last)) {
      event.preventDefault();
      (backwards ? last : first).focus();
    }
  }

  // Escape is bound on the overlay CONTAINER (`.rd-overlay`, `tabindex="-1"` so it can hold focus), and
  // keydown bubbles, so it fires only while focus is inside this dialog: always in (a)/(b), where focus is
  // trapped; in (c), only from the card. Not on `document`: in (c) the user may be typing in the editor,
  // Syncfusion uses Escape for its own dismiss gestures, and a global listener would minimize a card that
  // never had focus. Not on `.rd-card`: focus-on-open lands on the container, outside the card, so the
  // first Escape of every modal run would be lost. The handler is `dismiss()`.

  private setOpen(value: boolean): void {
    if (this.open === value) return;
    this.open = value;
    this.openChange.emit(value);
    if (!value) {
      // Synchronous, not left to the next `ngAfterViewChecked`: the app must be usable the moment the
      // card goes, and `minimize()` has already released by the time it gets here (idempotent).
      this.releaseModality();
      this.runStop$.next();
    }
    this.cdr.markForCheck();
  }

  /** Reconcile the DOM-level modal effects with {@link isModal}. Idempotent; called on every check. */
  private syncModality(): void {
    const wanted = this.isModal;
    if (wanted === this.modalActive) return;
    if (wanted) this.engageModality();
    else this.releaseModality();
  }

  /**
   * Engage: remember what had focus, make everything outside this dialog inert, move focus onto the
   * overlay container, and KEEP it there. The container rather than the first button, so a screen reader
   * announces the dialog itself (its `role`/`aria-modal`/`aria-label`) before any control, and so the
   * very first Escape or Tab is already ours.
   *
   * One `focus()` is not enough: in the editor Syncfusion takes focus back to its hidden text-target
   * iframe, which `inert` does not reach (a nested browsing context), and from there neither key binding
   * on `.rd-overlay` can fire. So focus is CONTAINED for as long as the modality lasts:
   * {@link containFocusWithin} owns the listeners, this method owns only the lifetime, and
   * {@link releaseModality} stays the one idempotent teardown.
   */
  private engageModality(): void {
    const overlay = this.overlayRef?.nativeElement;
    if (!overlay) return; // not rendered yet; the next check will engage it

    const active = this.doc.activeElement;
    this.previouslyFocused = active instanceof HTMLElement ? active : null;
    // The walk is anchored on the HOST, not on the overlay: the backdrop is the overlay's SIBLING
    // inside the host, so anchoring on the overlay would mark the dialog's own scrim inert and its
    // click-to-dismiss would silently stop working. The host is the boundary of "the dialog".
    this.releaseInert = applyBackgroundInert(this.hostRef.nativeElement, this.doc);
    // Same anchor as the inert walk, so the two layers agree about what counts as "inside the dialog".
    // The target is resolved lazily: Angular re-creates the overlay element across renders, so a
    // captured reference would go stale and re-assert focus onto a detached node.
    this.releaseFocusContainment = containFocusWithin(
      this.hostRef.nativeElement,
      () => this.overlayRef?.nativeElement ?? null,
      this.doc,
    );
    this.modalActive = true;
    overlay.focus({ preventScroll: true });
  }

  /**
   * Release: remove every `inert` attribute we added, stop trapping, and give focus back.
   *
   * Idempotent, because it has several callers: the `(b) -> (c)` transition (via
   * {@link syncModality}, since no user gesture drives that one), {@link minimize}, {@link setOpen},
   * `ngOnChanges` when the HOST writes `open = false`, and `ngOnDestroy`. Releasing only on dismiss
   * would leave a live focus trap and an inert page behind a card that claims `aria-modal="false"`.
   *
   * ORDER IS LOAD-BEARING: the focus containment is released FIRST. It is a document-level listener that
   * pulls focus back into the host, so a restore made while it is installed is undone by it.
   *
   * Focus is restored only when it is still inside this dialog, on `body`, or nowhere (`focusIsOurs`):
   * if the user has moved focus into the document, yanking it back would be worse than not restoring.
   * Do not widen it to restore unconditionally.
   */
  private releaseModality(): void {
    if (!this.modalActive) return;
    this.modalActive = false;
    // FIRST: stop containing focus, so the restore below is not fought by our own listener.
    this.releaseFocusContainment?.();
    this.releaseFocusContainment = null;
    this.releaseInert?.();
    this.releaseInert = null;

    const target = this.previouslyFocused;
    this.previouslyFocused = null;
    if (!target || !target.isConnected) return;

    const active = this.doc.activeElement;
    const overlay = this.overlayRef?.nativeElement;
    const focusIsOurs = !active || active === this.doc.body || (!!overlay && overlay.contains(active));
    if (focusIsOurs) target.focus({ preventScroll: true });
  }

  /** Drop the previous run's subscriptions and state, then attach to the current event stream. */
  private resetRun(): void {
    this.jobStop$.next();
    this.runStop$.next();
    this.jobId = null;
    this.trackedJob = null;
    this.terminal = null;
    this.terminalIsExpiredStartBudget = false;
    this.statusMessage = '';
    this.runEvents?.pipe(takeUntil(this.runStop$)).subscribe(event => this.onRunEvent(event));
    this.cdr.markForCheck();
  }

  private onRunEvent(event: AnalysisRunEvent): void {
    // Single-resolve: once (c) is latched, nothing on the raw stream can move the dialog again - with the
    // ONE exception below.
    if (this.terminal && !this.supersedesExpiredStartBudget(event)) return;

    switch (event.kind) {
      case 'job-started':
        this.attachToJob(event.jobId);
        break;

      case 'status':
        // State (a) only. From (b) on, `runDetail` composes the line from the tracked job's structured
        // status and counts. The fence is state (b), not "an id was captured": see registryOwnsRun.
        if (!this.registryOwnsRun) this.statusMessage = event.message;
        break;

      case 'progress':
        // Deliberately ignored: on the sync route these come from a poll of the sync-embedded jobId of a
        // run that already finished, and on the async route the registry already owns the same numbers.
        break;

      case 'sync-result':
      case 'job-result':
      case 'streaming-complete':
        // (a) -> (c). NOTE `sync-result` may carry a `result.jobId`; it is NOT read here, by design.
        if (!this.registryOwnsRun) {
          // If the terminal on screen is a start-budget expiry, this result RETRACTS it. Dropping the
          // provisional latch first is what lets `latchTerminal` write the true outcome.
          this.retractExpiredStartBudgetTerminal();
          this.latchTerminal('succeeded', '', 100);
        }
        break;

      case 'error':
        // (a) -> (c). While tracked, (b) -> (c) is the registry's call alone.
        if (!this.registryOwnsRun) {
          // A GENUINE error retracts a provisional expiry exactly as a result does. The expiry says the
          // server never answered; this says it answered and the run failed. Both cannot be true of one
          // run, and this one is the statement with the server behind it.
          this.retractExpiredStartBudgetTerminal();
          // Remember whether THIS terminal is the provisional one. Set AFTER the retraction above (which
          // clears the flag) and only on the branch that latches, so it never describes another arm's terminal.
          this.terminalIsExpiredStartBudget = event.startBudgetExpired === true;
          this.latchTerminal('failed', event.message, null);
        }
        break;

      case 'run-finished':
        // (a) -> (c) on the panel's own run terminal: the run ended with none of the events above (a
        // panel-owned streaming run destroyed mid-run, or the save before it rejected), so there is no
        // result: 'canceled', percent null. The `registryOwnsRun` fence is load-bearing: a tracked job
        // keeps running server-side after the panel goes, and an id with no registry row is not tracked.
        if (!this.registryOwnsRun) this.latchTerminal('canceled', '', null);
        break;

      case 'result-dropped':
        // The panel DISCARDED this run's result: the chapter/scene it was started on is no longer on
        // screen. Nothing is latched ("Done" would claim a success no surface showed, "Canceled" would
        // deny a run that succeeded and persisted); the card closes, the same end state the editor's
        // reconcile reaches when the result lands before the switch. No-op in state (b), as for results.
        if (!this.registryOwnsRun) this.setOpen(false);
        break;

      case 'streaming-token':
        break;

      default:
        // Exhaustiveness fence. Every member of AnalysisRunEvent must be answered above, even if the
        // answer is "ignore it": this switch returns void, so without this arm a member added to the
        // union compiles here as a silent no-op.
        assertUnhandledRunEvent(event);
    }
    this.cdr.markForCheck();
  }

  /**
   * Subscribe to the ONE job this run started.
   *
   * A repeated, IDENTICAL `job-started` is a no-op (the early return): it must NOT re-subscribe.
   * A DIFFERENT id supersedes: `jobStop$` tears the previous job's subscription down BEFORE the new one
   * is opened, so exactly one is ever live and a late emission for the old job cannot overwrite
   * `trackedJob` behind the new one's back. `runStop$` stays the OUTER teardown (the run boundary drops
   * everything regardless), so the two are composed rather than swapped.
   */
  private attachToJob(jobId: string): void {
    if (!jobId || this.jobId === jobId) return;
    this.jobStop$.next();
    this.jobId = jobId;
    this.registry.jobById$(jobId)
      .pipe(takeUntil(this.jobStop$), takeUntil(this.runStop$))
      .subscribe(job => {
        if (this.terminal) return;
        this.trackedJob = job;
        if (job && isTerminal(job.status)) {
          // Latch an EMPTY message, NOT `job.message`: that field is the backend's raw English prose
          // ("Proofread finished", or a .NET exception string). An empty message routes the `message`
          // getter through `runDetail`, which composes the localized sentence from the terminal STATUS.
          this.latchTerminal(job.status, '', job.status === 'succeeded' ? 100 : job.percent);
        }
        this.cdr.markForCheck();
      });
  }

  /**
   * May this event pass the single-resolve guard and replace a PROVISIONAL terminal?
   *
   * Only a start-budget expiry is provisional: the client composed it because it stopped WAITING, and it
   * does not cancel the run (there is no cancel endpoint), so a late result can still arrive and the
   * panel renders it. Without this the card would keep contradicting the panel below it, permanently.
   * It is not a hole in "(b) -> (c) is the registry's call alone": it requires `!registryOwnsRun`, and
   * the superseding event is this run's own outcome, off the same stream.
   *
   * Allowed: `sync-result` / `job-result` / `streaming-complete` (the run SUCCEEDED) and an `error`
   * without `startBudgetExpired` (the server answered and the run FAILED). Refused: `status`
   * (client-composed, proves nothing), `progress` (ignored everywhere here), `run-finished` (would
   * replace the expiry's actionable copy with less), `result-dropped` (the editor's reconcile already
   * closes a terminal card at a context switch), `job-started` (not an outcome), a second expiry.
   * A terminal from a genuine server error stays permanent. The flag is fenced here AND in
   * {@link retractExpiredStartBudgetTerminal}: a mutation test of the fence must remove both copies.
   */
  private supersedesExpiredStartBudget(event: AnalysisRunEvent): boolean {
    if (!this.terminalIsExpiredStartBudget || this.registryOwnsRun) return false;
    return event.kind === 'sync-result'
      || event.kind === 'job-result'
      || event.kind === 'streaming-complete'
      || (event.kind === 'error' && event.startBudgetExpired !== true);
  }

  /** Drop a provisional start-budget terminal so the real outcome can be latched over it. */
  private retractExpiredStartBudgetTerminal(): void {
    if (!this.terminalIsExpiredStartBudget) return;
    this.terminalIsExpiredStartBudget = false;
    this.terminal = null;
  }

  private latchTerminal(status: TerminalStatus, message: string, percent: number | null): void {
    if (this.terminal) return;
    this.terminal = { status, message, percent };
  }
}
