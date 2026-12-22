import { Injectable } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import {
  Observable, Subject, ReplaySubject, BehaviorSubject, Subscription, EMPTY,
  of, from, concat, defer, merge, timer, throwError,
  switchMap, catchError, finalize, map, retry, takeUntil, tap
} from 'rxjs';
import {
  AnalysisResultDto,
  AnalysisProgressDto,
  RunAnalysisRequest
} from '../models/analysis';
import { AnalysisService } from './analysis.service';
import { AnalysisProgressService } from './analysis-progress.service';
import { JobRegistryService, jobScopeLabel } from './job-registry.service';
import {
  analysisTypeLabelFor,
  formatRunDurationLabel,
  runChromeLang,
  runString,
} from '../i18n/run-strings';
import { proofreadRefusalOf } from '../utils/proofread-refusal';

/** Immutable snapshot of the component state needed for a run. */
export interface AnalysisRunContext {
  bookId: string;
  chapterId: string;
  sceneId: string | null;
  selectedAnalysisType: string;
  language: string;
  documentText: string;
  /** When to use analysis-jobs (chunked); from server config. Omit to use defaults (500 Proofread, 1500 LineEdit). */
  proofreadChunkTargetWords?: number;
  lineEditChunkTargetWords?: number;
}

/**
 * Discriminated-union events for one analysis run.
 *
 * Every member EXCEPT `'run-finished'` and `'result-dropped'` is emitted by the orchestration
 * observables below. Those two are emitted by `AnalysisPanelComponent` on its `runEvent` output only;
 * no observable in this service ever produces either. They travel on the same union so a host surface
 * has ONE channel to listen on, rather than a second parallel @Output.
 */
export type AnalysisRunEvent =
  | { kind: 'status'; message: string }
  | { kind: 'progress'; percent: number | null; message: string; rawStatus: string }
  | { kind: 'streaming-token'; token: string }
  | { kind: 'sync-result'; result: AnalysisResultDto }
  | { kind: 'job-started'; jobId: string }
  | { kind: 'job-result'; result: AnalysisResultDto }
  | { kind: 'streaming-complete'; latestResult: AnalysisResultDto }
  /**
   * A run failure the user must be told about.
   *
   * `startBudgetExpired` marks the ONE provisional error: {@link withStartTimeout}'s expiry. It is the
   * client giving up on waiting, not a verdict: the request is still in flight, there is no cancel
   * endpoint, and a result may still land, so a surface that resolved on it must let this run's own late
   * result correct it. Every other `error` is final, the client-composed supersession notice of
   * {@link AnalysisRunOrchestrationService.discardActiveRun} included (on the sync route an error comes
   * from `catchError`, which then COMPLETES, so nothing follows it).
   * Absent everywhere else on purpose: no consumer may treat a plain `error` as retractable.
   *
   * `resultMayExist` marks a failure after which the server may still hold a NEW result for this unit: the
   * client lost the answer, it did not get one. A surface must then ask the server before it shows an earlier
   * result as current. Absent = the server said the run produced nothing.
   *
   * `proofreadRefused` marks the server's refusal of a proofread whose tier is not set up: nothing started, and
   * the tier answer on screen is out of date.
   */
  | {
      kind: 'error'; message: string; startBudgetExpired?: true; resultMayExist?: true; proofreadRefused?: true;
    }
  /**
   * The panel's AUTHORITATIVE run terminal, on the channel the host binds.
   *
   * Emitted when the run ends WITHOUT any terminal event above: the run subscription completed or errored
   * with nothing to report, the save before a streaming run rejected, or a PANEL-OWNED (streaming) run was
   * destroyed mid-run. No payload: it says only "there is no longer a run behind this surface". A percent
   * still comes from `JobRegistryService`, and a registry-tracked run resolves off the registry alone.
   * Never emitted on unmount for a run owned by {@link AnalysisRunOrchestrationService.startRun}: that
   * run survives the panel, and a "Canceled" card would sit over a run the server is still working on.
   * Never emitted after a real terminal event: the panel emits it only while `isRunning`, which every
   * real terminal has already cleared.
   */
  | { kind: 'run-finished' }
  /**
   * This run produced a result, and the panel DISCARDED it as stale-context.
   *
   * Emitted by `AnalysisPanelComponent` IN PLACE OF `'sync-result'` / `'job-result'` when the run's
   * captured origin (the chapter/scene it was started on) no longer matches the context on screen. The
   * panel will not inject a prior chapter's suggestions and offsets into the document now open, so a host
   * surface must NOT report a success the app threw away. No payload: there is nothing to show. The
   * result is persisted server-side and re-surfaced by the panel's history load on the origin chapter.
   */
  | { kind: 'result-dropped' };

/**
 * Compile-time exhaustiveness fence for {@link AnalysisRunEvent}.
 *
 * Call it from the `default:` arm of every `switch (event.kind)`. The consumers return `void`, so without
 * it TypeScript accepts a switch that silently ignores a member. With it, a new member fails `ng build`
 * in every switch that has not decided what to do with it, including deciding explicitly to do nothing.
 *
 * Runtime behaviour is deliberately nil: an unknown event must never change a surface's state.
 */
export function assertUnhandledRunEvent(_event: never): void {
  // Intentionally empty. The parameter type is the whole point.
}

/**
 * Is this the ONE error shape the final-result read is allowed to retry - "the row is not there yet"?
 *
 * `GET analysis-jobs/{jobId}` answers 404 while the job's `AnalysisResult` row is not committed, a
 * TRANSIENT state on a run the server is finishing. Every other failure (500, a dropped connection, a
 * parse error) means something is wrong, and retrying it only delays the error the user needs. So exactly
 * 404, nothing else; a persistent 404 still surfaces as an error once the budget is spent.
 */
function isFinalResultNotFound(error: unknown): boolean {
  return (error as HttpErrorResponse | null | undefined)?.status === 404;
}

/**
 * Can a failed `/analyze` request have left a stored result behind? The server stores before it answers, so yes
 * whenever its own answer did not arrive: a dropped connection (status 0), a success that could not be read
 * (2xx), or a gateway's 502/503/504. The API's own 502 carries an `{ error }` body and means the model call failed.
 */
function resultMayExistAfter(error: unknown): boolean {
  if (!(error instanceof HttpErrorResponse)) return false;
  if (error.status === 0 || (error.status >= 200 && error.status < 300)) return true;
  return [502, 503, 504].includes(error.status) && typeof error.error?.error !== 'string';
}

/**
 * Does this event PROVE the server answered? The start budget's one cancellation condition.
 *
 * `'status'` is the ONE member that proves nothing: it is composed on the CLIENT
 * ({@link AnalysisRunOrchestrationService.emitInitialStatusForRun}) and emitted the instant the run is
 * subscribed, before a byte has left the browser, and it is what stays on screen during a hang.
 *
 * Everything else exists only because a request came back. The two PANEL-emitted members never travel on
 * an observable this guard wraps, but they END the run, so "yes, stop the timer" is the only answer that
 * is not a leak. The `default` arm is the exhaustiveness fence: a new member must be classified here,
 * not silently treated as "not proof", which would time out a healthy new lifecycle signal.
 */
function provesServerAnswered(event: AnalysisRunEvent): boolean {
  switch (event.kind) {
    case 'status':
      return false;
    case 'progress':
    case 'streaming-token':
    case 'job-started':
    case 'sync-result':
    case 'job-result':
    case 'streaming-complete':
    case 'error':
    case 'run-finished':
    case 'result-dropped':
      return true;
    default:
      assertUnhandledRunEvent(event);
      return true;
  }
}

/** Parsed progress update returned by handleProgressUpdate (internal use). */
interface ProgressUpdateResult {
  status: string;
  message: string;
  progressPercent: number | null;
}

/**
 * Bounded START budget for a run: how long the client waits for the server's FIRST answer of any kind
 * before it gives the user their app back ({@link withStartTimeout}). Without it, a server that accepts the
 * connection and never answers keeps the request open with no limit in the browser, the dev proxy or this
 * client. It must clear a healthy SYNC run, whose first answer is the whole analysis, not a dispatch; the
 * ASYNC dispatch answers as soon as the job is enqueued.
 *
 * It CAN misfire on a healthy sync run, and no constant prevents that: wall clock tracks GENERATED TOKEN
 * COUNT, bounded only by a setting such as `Ollama_LineEdit.NumPredict`, so a budget that never
 * misfired would be as long as the endless wait it exists to end. Do NOT raise it to buy fewer false
 * alarms. The misfire is RETRACTABLE instead: the expiry carries `startBudgetExpired: true`, and the run
 * dialog lets this run's own late result retract that terminal, so firing early self-corrects while
 * firing late is the defect.
 */
export const RUN_START_BUDGET_MS = 180_000;

/**
 * The run this service currently OWNS ({@link AnalysisRunOrchestrationService.startRun}), described in
 * the vocabulary every surface asks about it in, so a panel that remounts mid-run can answer "is a run in
 * flight for what I am showing?" without having started it.
 *
 * For an ASYNC run, `jobId` fills in the moment the dispatch answers, and from then on
 * `JobRegistryService` is the authority on the run's progress and terminal. For a SYNC run there is no
 * registry row at all, and this is the only description that exists.
 */
export interface ActiveRunContext {
  /** Opaque per-run identity, so a consumer can dedupe "this run's terminal" without a jobId. */
  runId: string;
  bookId: string;
  chapterId: string;
  sceneId: string | null;
  analysisType: string;
  /** The registry job id once the run dispatched async; null while it is sync or not yet dispatched. */
  jobId: string | null;
}

/**
 * A run terminal that NOBODY WAS THERE TO HEAR, held until a surface for that unit asks for it.
 *
 * An owned run outlives every surface, but its terminal travels only on its own event stream, which ends
 * with the run. Nobody is subscribed when the author started another run (which detaches the panel and
 * supersedes this one) or the panel was destroyed by an Edit-help tab or Review/Edit switch; without this
 * an `{ kind: 'error' }` would reach no surface, leaving the previous result on screen as if current.
 *
 * ONE slot, not a ledger: at most one run is owned at a time, so a second unheard terminal supersedes the
 * first. A NOTICE, not a record: the result itself is the server's, re-surfaced through History and the
 * registry. Recorded ONLY when the stream had no observer (a rendered terminal is never re-shown), and
 * cleared for a unit the moment a new run starts on it, so it never appears over a run just begun.
 */
export interface UnheardRunTerminal {
  /** The run that produced it, so a consumer can dedupe against its own handling of the same run. */
  runId: string;
  bookId: string;
  chapterId: string;
  sceneId: string | null;
  analysisType: string;
  /** Ready to render: composed in the RUN's language, like every other string this service emits. */
  message: string;
  /** The error event's own flag (see {@link AnalysisRunEvent}). */
  proofreadRefused?: true;
}

/** The unit a {@link UnheardRunTerminal} is claimed for: the tuple every run surface keys on. */
export interface RunTerminalScope {
  bookId: string;
  chapterId: string;
  sceneId: string | null;
  analysisType: string;
}

/**
 * How many of a run's events are replayed to a subscriber of {@link
 * AnalysisRunOrchestrationService.startRun}.
 *
 * The service subscribes the run FIRST (that is what makes it outlive the panel) and the caller
 * subscribes right after, by which time the opening `'status'` (and, for a stub or a fail-fast path, the
 * whole run) has already been emitted. The buffer only has to survive that one call stack.
 */
const RUN_EVENT_REPLAY = 64;

@Injectable({ providedIn: 'root' })
export class AnalysisRunOrchestrationService {
  /** The run this service owns, or null. See {@link ActiveRunContext}. */
  private readonly activeRunSubject = new BehaviorSubject<ActiveRunContext | null>(null);

  /** The owned run, as a stream. Emits null when no run is in flight. */
  readonly activeRun$: Observable<ActiveRunContext | null> = this.activeRunSubject.asObservable();

  /** The owned run's current description, or null. Synchronous read of {@link activeRun$}. */
  get activeRun(): ActiveRunContext | null {
    return this.activeRunSubject.value;
  }

  /** The owned run's subscription: what keeps the HTTP request alive across a panel unmount. */
  private activeRunSub: Subscription | null = null;

  /** The owned run's event stream, multicast so a caller's unsubscribe does not cancel the run. */
  private activeRunEvents: ReplaySubject<AnalysisRunEvent> | null = null;

  /**
   * The context the owned run was STARTED with, held for the whole run.
   *
   * It carries two things {@link ActiveRunContext} does not: the run's `language`, to compose a
   * supersession terminal in the language the run's surfaces render in, and the captured-origin snapshot,
   * so a terminal is keyed to the unit the API ran rather than to whatever is on screen when it fires.
   */
  private activeRunCtx: AnalysisRunContext | null = null;

  /** The last run terminal nobody was listening to. See {@link takeUnheardRunTerminal}. */
  private unheardTerminal: UnheardRunTerminal | null = null;

  /** Monotonic source of {@link ActiveRunContext.runId}. */
  private runSeq = 0;

  /**
   * Bounded read-after-write budget for {@link loadFinalResultForJob}. Must equal the panel's
   * `proofreadFinalizeMaxRetries` / `proofreadFinalizeRetryMs` (3 x 600ms): both wait out the same window
   * (a row the server just wrote becoming visible to the next GET). About 1.8s in total, well under a
   * perceived hang, and a persistent 404 still fails.
   */
  private readonly finalResultRetryMax = 3;
  private readonly finalResultRetryDelayMs = 600;

  /** Bounded start budget for this instance. See {@link RUN_START_BUDGET_MS}. */
  private readonly runStartTimeoutMs = RUN_START_BUDGET_MS;

  constructor(
    private analysisService: AnalysisService,
    private analysisProgressService: AnalysisProgressService,
    /** The registry is written from HERE, not from the panel: see {@link publishJobToRegistry}. */
    private jobRegistry: JobRegistryService
  ) {}

  /**
   * Mint the stop subject for ONE poll. It belongs to that poll's pipeline and to nothing else: it does
   * NOT cancel any other poll and is registered nowhere, so no service-wide teardown can reach another
   * run's poll. {@link releaseProgressStop} ends it, and the pipeline's `finalize` guarantees that on
   * every ending, including the owner discarding the run.
   */
  private createProgressStop(): Subject<void> {
    return new Subject<void>();
  }

  /**
   * End one poll. Safe to call more than once for the same subject: `next` after `complete` is a no-op,
   * which is what lets the terminal-status branches release eagerly and `finalize` release again.
   */
  private releaseProgressStop(stop$: Subject<void>): void {
    stop$.next();
    stop$.complete();
  }

  /**
   * Start a run and OWN it: subscribe it here, so the request survives the caller going away.
   * `AnalysisPanelComponent` is `@if`-mounted and destroyed by an Edit-help sub-tab or Review/Edit
   * switch; a run it subscribed would be cancelled with it.
   *
   * The caller gets a MULTICAST view: unsubscribing detaches that consumer only, and the run keeps going.
   * It replays ({@link RUN_EVENT_REPLAY}) because the run is subscribed before this returns, so a caller
   * subscribing on the next line would otherwise miss the opening `'status'`.
   *
   * Starting a run DISCARDS the previously owned one: one run at a time, the newest being the one the user
   * asked for. The panel's guard (`isRunningForCurrentContext`) is context-scoped, so a run on chapter B
   * may start while chapter A's is in flight; refusing it would strand the author behind a run they cannot
   * cancel. {@link discardActiveRun} ends an old run that has no jobId with a real terminal, kept as an
   * {@link UnheardRunTerminal} when no surface is attached; a dispatched async job keeps running.
   */
  startRun(ctx: AnalysisRunContext, saveBeforeRun?: () => Promise<void>): Observable<AnalysisRunEvent> {
    this.discardActiveRun();
    // AFTER the discard, so it drops a notice that discard may just have recorded as well as any older
    // one: a pending failure for the unit that is STARTING a run is moot the instant that run starts,
    // and leaving one would let a previous failure paint a banner over a run that has only just begun.
    // A notice for another unit - the ordinary case, chapter A superseded by a start on chapter B - is
    // untouched, which is the whole point of keying it.
    this.clearUnheardTerminalFor(ctx);

    const events = new ReplaySubject<AnalysisRunEvent>(RUN_EVENT_REPLAY);
    this.activeRunEvents = events;
    this.activeRunCtx = ctx;
    const runId = `run-${++this.runSeq}`;
    this.activeRunSubject.next({
      runId,
      bookId: ctx.bookId,
      chapterId: ctx.chapterId,
      sceneId: ctx.sceneId ?? null,
      analysisType: ctx.selectedAnalysisType,
      jobId: null,
    });

    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      // Only clear if THIS run is still the owned one: a superseding startRun has already replaced both
      // fields and must not have them nulled out from under it by the run it superseded.
      if (this.activeRunEvents === events) {
        this.activeRunEvents = null;
        this.activeRunSub = null;
        this.activeRunCtx = null;
        this.activeRunSubject.next(null);
      }
      events.complete();
    };

    const sub = this.runAnalysisAfterSave(ctx, saveBeforeRun).subscribe({
      next: event => {
        // The dispatch answered: from here the REGISTRY owns this run's progress and terminal, and the
        // id is published so a consumer can tell "the sync run I was watching ended" from "the async job
        // I was watching ended" without guessing.
        if (event.kind === 'job-started') {
          const current = this.activeRunSubject.value;
          if (current && this.activeRunEvents === events) {
            this.activeRunSubject.next({ ...current, jobId: event.jobId });
          }
          // BEFORE the event is fanned out, so every surface that answers it (the panel's in-page
          // banner reads `jobById$` for exactly this id) finds the row already there.
          this.publishJobToRegistry(ctx, event.jobId);
        }
        events.next(event);
        // AFTER the fan-out, so "did anyone hear it?" is asked of the delivery that just happened rather
        // than of the moment before it. Covers every error this union can carry - a 500, the start-budget
        // expiry, a final-result read that ran out of patience - because from the author's side they are
        // one fact: the run they started is over and there is nothing on screen that says so.
        if (event.kind === 'error') this.recordUnheardTerminal(ctx, runId, event.message, events, event.proofreadRefused);
      },
      error: () => end(),
      complete: () => end(),
    });
    // A run that finishes synchronously (a fail-fast path, or an `of()`-backed stub) has already run
    // `end()` by the time `subscribe` returns, so only record the subscription when it is still live.
    if (!ended) this.activeRunSub = sub;

    return events.asObservable();
  }

  /**
   * Drop the owned run when a new one supersedes it: unsubscribe it (which cancels its request and tears
   * down its poll), TELL anyone who can still be told, and clear the published description.
   *
   * It ends with an ordinary `{ kind: 'error' }`, not a bare `complete()`, which reads as a normal finish:
   * a superseded run with no jobId (a sync run, or one still waiting on its pre-run save or its dispatch)
   * has its request aborted and no registry row or job id anywhere, so without the error it vanishes with
   * no message. No consumer needs a new notion of "over".
   *
   * ONLY a run with no jobId is reported. A dispatched async job keeps running: the registry's own poll
   * (started by `JobRegistryService.track()`) is not this subscription's child, so the Activity Center,
   * the origin chapter's disabled Run button and the job's terminal all still come through the registry.
   * This discard costs it only the orchestration-side poll; reporting it stopped would be a false ending.
   */
  private discardActiveRun(): void {
    const superseded = this.activeRunSubject.value;
    const ctx = this.activeRunCtx;
    const events = this.activeRunEvents;
    this.activeRunSub?.unsubscribe();
    this.activeRunSub = null;
    this.activeRunEvents = null;
    this.activeRunCtx = null;
    if (superseded && ctx && !superseded.jobId) {
      const lang = runChromeLang(ctx.language);
      const message = runString(lang, 'runSuperseded', {
        type: analysisTypeLabelFor(lang, ctx.selectedAnalysisType),
      });
      // Live first, for any surface still attached to THIS run's stream: a run ends with a terminal on its
      // own stream. In production nothing is: `startRun`'s one caller, the panel, detaches before calling
      // it (the run dialog listens downstream of the panel, not here), so `observed` is false and the
      // durable record below is what does the work.
      events?.next({ kind: 'error', message, resultMayExist: true });
      this.recordUnheardTerminal(ctx, superseded.runId, message, events);
    }
    events?.complete();
    if (this.activeRunSubject.value !== null) this.activeRunSubject.next(null);
  }

  /**
   * Keep a terminal NO SURFACE HEARD, so the next surface for that unit can say what happened.
   *
   * The `observed` test is the whole rule: a stream that still had a subscriber delivered the terminal to
   * a live surface, and re-showing it would report one failure twice; one with none reached nothing, and
   * the author is owed it once a surface for that unit exists. See {@link UnheardRunTerminal}.
   *
   * Keyed by the run's CAPTURED ORIGIN (`ctx`), never live state: a terminal can land after the author
   * moved on, and live state would offer chapter A's failure to chapter B.
   */
  private recordUnheardTerminal(
    ctx: AnalysisRunContext,
    runId: string,
    message: string,
    events: ReplaySubject<AnalysisRunEvent> | null,
    proofreadRefused?: true
  ): void {
    if (events?.observed) return;
    this.unheardTerminal = {
      runId,
      bookId: ctx.bookId,
      chapterId: ctx.chapterId,
      sceneId: ctx.sceneId ?? null,
      analysisType: ctx.selectedAnalysisType,
      message,
      ...(proofreadRefused ? { proofreadRefused } : {}),
    };
  }

  /** Drop a pending notice for one unit, because that unit is about to have a run of its own. */
  private clearUnheardTerminalFor(scope: AnalysisRunContext): void {
    if (this.matchesUnheardTerminal({
      bookId: scope.bookId,
      chapterId: scope.chapterId,
      sceneId: scope.sceneId ?? null,
      analysisType: scope.selectedAnalysisType,
    })) {
      this.unheardTerminal = null;
    }
  }

  /**
   * Claim the pending terminal for this unit, if there is one. SINGLE-SHOT: it is cleared by the read.
   *
   * A surface calls this whenever it re-derives its run state (on mount and on a context change), which
   * covers both a panel that mounts after a run failed while it was unmounted and a panel that returns to
   * the chapter whose run was superseded. A terminal for another unit is left alone.
   */
  takeUnheardRunTerminal(scope: RunTerminalScope): UnheardRunTerminal | null {
    if (!this.matchesUnheardTerminal(scope)) return null;
    const terminal = this.unheardTerminal;
    this.unheardTerminal = null;
    return terminal;
  }

  private matchesUnheardTerminal(scope: RunTerminalScope): boolean {
    const pending = this.unheardTerminal;
    return !!pending
      && pending.bookId === scope.bookId
      && pending.chapterId === scope.chapterId
      && pending.sceneId === (scope.sceneId ?? null)
      && pending.analysisType === scope.analysisType;
  }

  /**
   * Publish a freshly dispatched async job to {@link JobRegistryService}, the registry's ONE write for this
   * kind of job. It lives here because the run outlives the panel (an Edit-help tab switch destroys it): a
   * panel write misses a dispatch that answers after the unmount, until a reload's `reattach`.
   *
   * The scope comes from the context the run was STARTED with (`ctx`, built in the same tick as the
   * panel's `runOrigin*` capture), never from live state: the dispatch can answer after a chapter, scene
   * or type switch, and live state would key the job to a unit the API did not run.
   *
   * `sceneId` is `undefined`, not `null`, on a chapter run: `pickMeta` writes only `!== undefined`
   * properties, so a merge cannot DEMOTE a tracked scene job to a chapter job.
   *
   * The no-bookId branch is unreachable (`runAnalysis()` refuses to start without one); a silent miss would
   * leave a server job on no surface, so it warns on the `[AnalysisRun]` convention, without ids or text.
   */
  private publishJobToRegistry(ctx: AnalysisRunContext, jobId: string): void {
    if (!ctx.bookId) {
      console.warn('[AnalysisRun] job-started with no bookId: the job was not published to the registry', {
        analysisType: ctx.selectedAnalysisType,
      });
      return;
    }
    // Every async analysis type (Proofread, LineEdit, Linguistic, Literary, Summarization) shares the one
    // `proofread` JobKind; `analysisType` carries the distinction so the row titles correctly. `track()`
    // is idempotent per jobId, so a later reattach cannot double-track this job. The scope label is worded
    // in the RUN's language through the registry's own `jobScopeLabel` table, the one reattach and child
    // discovery use too, so a live job and the same job re-discovered after a reload read identically.
    this.jobRegistry.track('proofread', ctx.bookId, jobId, {
      analysisType: ctx.selectedAnalysisType,
      chapterId: ctx.chapterId || undefined,
      // The SCENE half of the same captured origin. Without it the registry cannot tell this job apart
      // from a chapter-scoped run of the same type in the same chapter, so a remounted panel showing
      // the CHAPTER would read a scene run as its own and disable its button.
      sceneId: ctx.sceneId ?? undefined,
      scopeLabel: jobScopeLabel(ctx.sceneId ? 'scene' : 'chapter', ctx.language),
    });
  }

  /**
   * Decide whether a run uses the async job flow (analysis-jobs + analysis-progress poll) instead of a
   * blocking synchronous /analyze request.
   *  - Single-shot whole-chapter analyses (Linguistic/Literary/Summarization): ALWAYS async. Each can run
   *    for minutes, and a synchronous request risks a proxy/browser timeout that loses a result the server
   *    persisted. The backend reads the chapter from the DB, so no documentText is needed to decide.
   *  - Proofread/LineEdit: async only above the server chunk threshold; shorter documents run inline.
   * Any other type (`Custom`, which is not startable) answers `false`.
   */
  shouldUseAsyncJob(ctx: AnalysisRunContext): boolean {
    const { selectedAnalysisType: analysisType, documentText, proofreadChunkTargetWords, lineEditChunkTargetWords } = ctx;
    if (
      analysisType === 'LinguisticAnalysis'
      || analysisType === 'LiteraryAnalysis'
      || analysisType === 'Summarization'
    ) {
      return true;
    }
    if (analysisType !== 'Proofread' && analysisType !== 'LineEdit') return false;
    if (!documentText?.trim()) return false;
    const words = documentText.trim().split(/\s+/).filter(Boolean).length;
    const proofreadThreshold = proofreadChunkTargetWords ?? 500;
    const lineEditThreshold = lineEditChunkTargetWords ?? 1500;
    if (analysisType === 'Proofread') return words > proofreadThreshold;
    return words > lineEditThreshold;
  }

  /**
   * Compute the initial human-readable status for the run dialog's state (a). Uses ctx chunk thresholds
   * when provided.
   *
   * Composed from {@link runString} in `ctx.language`'s chrome language, which is the SAME language
   * the dialog and the panel render in (`ctx.language` is the panel's normalized `bookLanguage`).
   */
  emitInitialStatusForRun(ctx: AnalysisRunContext, isStreaming: boolean = false): string {
    const lang = runChromeLang(ctx.language);
    const type = ctx.selectedAnalysisType || '';
    const typeLabel = analysisTypeLabelFor(lang, type);
    const documentText = ctx.documentText;
    const proofreadChunk = ctx.proofreadChunkTargetWords ?? 500;
    const lineEditChunk = ctx.lineEditChunkTargetWords ?? 1500;
    if (type === 'Proofread' && documentText?.trim()) {
      const words = documentText.trim().split(/\s+/).filter(Boolean).length;
      const chunks = Math.max(1, Math.ceil(words / proofreadChunk));
      if (chunks > 1) {
        return runString(lang, isStreaming ? 'runChunkedStreaming' : 'runChunked',
          { type: typeLabel, parts: chunks, words: proofreadChunk });
      }
    }
    if (type === 'LineEdit' && documentText?.trim() && !isStreaming) {
      const words = documentText.trim().split(/\s+/).filter(Boolean).length;
      const chunks = Math.max(1, Math.ceil(words / lineEditChunk));
      if (chunks > 1) {
        return runString(lang, 'runChunked', { type: typeLabel, parts: chunks, words: lineEditChunk });
      }
    }
    return runString(lang, isStreaming ? 'runStartingStreaming' : 'runStarting', { type: typeLabel });
  }

  /**
   * Process a progress DTO into a human-readable status and numeric percent.
   *
   * `language` is REQUIRED, not defaulted: every caller has the run's language in hand, and a default is
   * how an English sentence ends up in Hebrew chrome unnoticed.
   * The message is composed from the DTO's STRUCTURED fields (`status`, `completedChunks`,
   * `totalChunks`); the DTO's own prose `message` is never read.
   */
  handleProgressUpdate(p: AnalysisProgressDto, language: string): ProgressUpdateResult {
    const lang = runChromeLang(language);
    const status = (p.status || '').toLowerCase();
    const total = p.totalChunks || 0;
    // Use completedChunks (monotonic) for the label so it never goes backwards with parallel execution.
    const completed = typeof p.completedChunks === 'number' && p.completedChunks >= 0
      ? p.completedChunks
      : (total > 0 && typeof p.estimatedCompletionPercent === 'number' && p.estimatedCompletionPercent >= 0
        ? Math.round((p.estimatedCompletionPercent / 100) * total)
        : 0);

    const label = analysisTypeLabelFor(lang, (p.analysisType || '').trim() || 'Proofread');

    let message: string;
    if (status === 'failed') {
      message = runString(lang, 'runFailed', { type: label });
    } else if (status === 'canceled') {
      message = runString(lang, 'runCanceled', { type: label });
    } else if (total > 0 && completed > 0) {
      message = runString(lang, 'progressCompleted', { type: label, completed, total });
    } else if (total > 0) {
      message = runString(lang, 'progressAnalyzing', { type: label });
    } else if (status === 'pending') {
      message = runString(lang, 'progressPreparing', { type: label });
    } else {
      message = runString(lang, 'progressRunning', { type: label });
    }

    let progressPercent: number | null = null;
    if (status === 'succeeded') {
      progressPercent = 100;
    } else if (typeof p.estimatedCompletionPercent === 'number' && p.estimatedCompletionPercent >= 0) {
      progressPercent = Math.max(0, Math.min(100, p.estimatedCompletionPercent));
    } else if (total > 0 && completed >= 0) {
      // Fallback: derive from completedChunks/totalChunks so progress bar updates during run
      progressPercent = Math.max(0, Math.min(100, Math.round((100 * completed) / total)));
    }

    return { status, message, progressPercent };
  }

  /**
   * Compute a localized duration label from a run start timestamp.
   * Pure function: pass the same clock source for start and (optionally) end to avoid mixing performance.now() and Date.now().
   *
   * `language` is required and the unit suffixes come from the run-string map, never a hardcoded Latin
   * `s` / `m` inside Hebrew chrome.
   *
   * @param runStartedAt Start time from performance.now() or Date.now() (must match endTime clock if provided).
   * @param language The run's language (the book language); normalized by {@link runChromeLang}.
   * @param endTime Optional end time; if omitted, uses the same clock as runStartedAt would use (performance.now() or Date.now()).
   */
  formatRunDuration(runStartedAt: number | null, language: string, endTime?: number): string | null {
    if (runStartedAt == null) return null;
    const now = endTime ?? (typeof performance !== 'undefined' ? performance.now() : Date.now());
    return formatRunDurationLabel(runChromeLang(language), now - runStartedAt);
  }

  /**
   * Prompt the user to confirm re-analysis when there are pending suggestions.
   *
   * The scope is a closed `'chapter' | 'scene'` union, worded here from the run-string map, so a caller
   * cannot put an English word verbatim inside a Hebrew sentence.
   */
  confirmReanalysisIfPendingSuggestions(
    pendingCount: number,
    scope: 'chapter' | 'scene',
    language: string
  ): boolean {
    if (!pendingCount) return true;
    const lang = runChromeLang(language);
    const scopeLabel = runString(lang, scope === 'scene' ? 'scopeScene' : 'scopeChapter');
    const message = pendingCount === 1
      ? runString(lang, 'reanalysisConfirmOne', { scope: scopeLabel })
      : runString(lang, 'reanalysisConfirmMany', { scope: scopeLabel, count: pendingCount });
    return window.confirm(message);
  }

  /**
   * Orchestrate the full sync/async run lifecycle:
   * optionally save → emit initial status → dispatch to sync or async path.
   *
   * Emits AnalysisRunEvent items; the component handles state mutations in its
   * subscription handler.
   */
  runAnalysisAfterSave(
    ctx: AnalysisRunContext,
    saveBeforeRun?: () => Promise<void>
  ): Observable<AnalysisRunEvent> {
    // Composing a run never stops another run's poll: supersession is the OWNER's job ({@link startRun}
    // discards the previous run, and its poll goes with its subscription).
    const initialStatus = this.emitInitialStatusForRun(ctx);
    const run$: Observable<AnalysisRunEvent> = concat(
      of<AnalysisRunEvent>({ kind: 'status', message: initialStatus }),
      defer(() => this.doRunAnalysis(ctx))
    );
    const withSave$ = saveBeforeRun
      ? from(saveBeforeRun()).pipe(switchMap(() => run$))
      : run$;
    // The guard wraps the SAVE too, not just the run. A `saveBeforeRun()` promise that never settles
    // emits nothing at all - not even the initial `status` - so it is the one path on which the dialog
    // can sit in state (a) with no event ever having crossed the channel.
    return this.withStartTimeout(withSave$, ctx);
  }

  /**
   * Bound how long a run may produce NO answer from the server, so the run dialog's modal state (a)
   * cannot last forever. The budget and why it is that number: {@link RUN_START_BUDGET_MS}.
   *
   * It lives on the RUN, not the dialog: the dialog is a VIEW over `runEvents$` plus the registry and
   * runs no clock (`docs/FRONTEND_ARCHITECTURE_NOTES.md`, the run dialog section). The expiry is a
   * `{ kind: 'error' }`, so the dialog's existing `terminal` latch releases the modal; it carries
   * `startBudgetExpired: true`, which is what lets this run's late result retract it. Keep the flag.
   *  - Subscription-scoped: `defer` mints the guard per subscription, so every run gets a fresh budget
   *    and no field on this singleton can go stale. `finalize` cancels the timer when the run ends.
   *  - Void on the FIRST proof the server answered ({@link provesServerAnswered}), so a slow but healthy
   *    run is never killed.
   *  - It does NOT cancel the run (there is no cancel endpoint): a late result still arrives, which is why
   *    the copy says the run did not start rather than that it failed.
   * `doRunStreaming` is NOT wrapped: it has no template caller and its silence is time-to-first-token, so
   * wiring it to a control needs its own budget decision.
   */
  private withStartTimeout(
    run$: Observable<AnalysisRunEvent>,
    ctx: AnalysisRunContext
  ): Observable<AnalysisRunEvent> {
    return defer(() => {
      const answered$ = new Subject<void>();
      const expiry$ = timer(this.runStartTimeoutMs).pipe(
        takeUntil(answered$),
        map((): AnalysisRunEvent => {
          const lang = runChromeLang(ctx.language);
          // An expiry leaves no HTTP error to correlate against (the request is still open), so it is
          // logged on the bracketed-tag console.warn convention. Ids and document text are never logged.
          console.warn('[AnalysisRun] start budget expired: no answer from the server', {
            analysisType: ctx.selectedAnalysisType,
            timeoutMs: this.runStartTimeoutMs,
          });
          return {
            kind: 'error',
            // Marks this terminal as PROVISIONAL. The run was not cancelled (it cannot be), so a
            // surface that resolves on this must accept this run's own later result as a correction.
            startBudgetExpired: true,
            resultMayExist: true,
            message: runString(lang, 'runStartTimedOut', {
              type: analysisTypeLabelFor(lang, ctx.selectedAnalysisType),
            }),
          };
        }),
      );
      const watched$ = run$.pipe(
        tap(event => { if (provesServerAnswered(event)) answered$.next(); }),
        // Covers the endings `tap` cannot see: the run completing or erroring with nothing to report, and
        // the subscriber walking away. Without it a completed run would leave the timer pending and the
        // merged stream would not complete until the budget elapsed.
        finalize(() => answered$.next()),
      );
      // ORDER IS LOAD-BEARING: `expiry$` must be subscribed BEFORE `watched$`, so its `takeUntil`
      // listener is already installed when `watched$` runs. A run that completes SYNCHRONOUSLY on
      // subscribe (a path that fails fast, or any `of()`-backed stub) fires `finalize` inside its own
      // subscribe call, and with the sources the other way round that cancellation would be published to
      // a subject nobody was listening to yet - leaving a live timer behind a finished run.
      return merge(expiry$, watched$);
    });
  }

  /** Route to sync or async-job path based on server chunk thresholds in ctx. */
  doRunAnalysis(ctx: AnalysisRunContext): Observable<AnalysisRunEvent> {
    if (this.shouldUseAsyncJob(ctx)) {
      return this.doRunAnalysisAsyncJob(ctx);
    }
    return this.doRunAnalysisSync(ctx);
  }

  /** Synchronous /analyze path (short texts, non-Proofread types, fallback). */
  doRunAnalysisSync(ctx: AnalysisRunContext): Observable<AnalysisRunEvent> {
    const body = this.buildRequestBody(ctx);
    return this.analysisService
      .run(ctx.bookId, ctx.chapterId, body, ctx.sceneId ?? undefined)
      .pipe(
        switchMap((result): Observable<AnalysisRunEvent> => {
          const resultEvent: AnalysisRunEvent = { kind: 'sync-result', result };
          if (result.jobId) {
            return concat(
              of(resultEvent),
              this.startProgressPollingIfNeeded(ctx.bookId, ctx.chapterId, result, ctx.language)
            );
          }
          return of(resultEvent);
        }),
        catchError((err): Observable<AnalysisRunEvent> => {
          // No poll teardown here: this error ENDS this run's stream, which already releases the only poll
          // this run could have opened (the `concat`ed `startProgressPollingIfNeeded` above). Never reach
          // from one run into another run's poll.
          return of<AnalysisRunEvent>({
            kind: 'error',
            message: this.runFailureMessage(err, ctx.language),
            ...(resultMayExistAfter(err) ? { resultMayExist: true } : {}),
            ...(proofreadRefusalOf(err) ? { proofreadRefused: true } : {}),
          });
        })
      );
  }

  /**
   * Async job-based flow: start an analysis job, poll progress, fetch final result.
   * Falls back to sync path if the backend doesn't return a jobId or rejects, except for a refused proofread.
   */
  doRunAnalysisAsyncJob(ctx: AnalysisRunContext): Observable<AnalysisRunEvent> {
    const body = this.buildRequestBody(ctx);
    return this.analysisService
      .startAsync(ctx.bookId, ctx.chapterId, body, ctx.sceneId ?? undefined)
      .pipe(
        switchMap((res): Observable<AnalysisRunEvent> => {
          if (!res?.jobId) {
            return this.doRunAnalysisSync(ctx);
          }
          const lang = runChromeLang(ctx.language);
          const label = analysisTypeLabelFor(lang, ctx.selectedAnalysisType);
          return concat(
            of<AnalysisRunEvent>({ kind: 'job-started', jobId: res.jobId }),
            of<AnalysisRunEvent>({ kind: 'status', message: runString(lang, 'jobStarted', { type: label }) }),
            this.startProgressPollingForJob(
              ctx.bookId, ctx.chapterId, res.jobId, ctx.selectedAnalysisType, ctx.language
            )
          );
        }),
        // A refused proofread is an answer, not a failed dispatch: the sync route would refuse it again.
        catchError((err): Observable<AnalysisRunEvent> => {
          const refusal = proofreadRefusalOf(err);
          return refusal
            ? of<AnalysisRunEvent>({ kind: 'error', message: refusal, proofreadRefused: true })
            : this.doRunAnalysisSync(ctx);
        })
      );
  }

  /** Streaming analysis flow. Emits streaming-token events, then a single streaming-complete. */
  doRunStreaming(ctx: AnalysisRunContext): Observable<AnalysisRunEvent> {
    const body = this.buildRequestBody(ctx, true);
    let accumulated = '';

    return new Observable<AnalysisRunEvent>(subscriber => {
      const inner = this.analysisService
        .runStream(ctx.bookId, ctx.chapterId, body, ctx.sceneId ?? undefined)
        .subscribe({
          next: (token) => {
            accumulated += token;
            subscriber.next({ kind: 'streaming-token', token });
          },
          error: (err) => {
            // `runStream` errors only when the stream itself is lost, and the server stores after its last token.
            subscriber.next({
              kind: 'error', message: this.runFailureMessage(err, ctx.language), resultMayExist: true,
            });
            subscriber.complete();
          },
          complete: () => {
            const latestResult: AnalysisResultDto = {
              id: '',
              chapterId: ctx.chapterId,
              type: ctx.selectedAnalysisType,
              resultText: accumulated,
              createdAt: new Date().toISOString(),
              analysisType: ctx.selectedAnalysisType,
              // Stamp the language the run used. Without it LinguisticResultComponent treats a missing
              // language as Hebrew (RTL + Hebrew labels), so English results would render incorrectly.
              language: ctx.language
            };
            subscriber.next({ kind: 'streaming-complete', latestResult });
            subscriber.complete();
          }
        });
      return () => inner.unsubscribe();
    });
  }

  /** Poll progress for a sync result that returned a jobId (chunked run display). */
  startProgressPollingIfNeeded(
    bookId: string,
    chapterId: string,
    result: AnalysisResultDto,
    language: string
  ): Observable<AnalysisRunEvent> {
    if (!bookId || !chapterId || !result.jobId) return EMPTY;
    const type = result.analysisType || result.type;
    const stop$ = this.createProgressStop();
    return this.analysisProgressService
      .pollProgress(bookId, chapterId, result.jobId, stop$)
      .pipe(
        map((p): AnalysisRunEvent => {
          const update = this.handleProgressUpdate(p, language);
          if (update.status === 'succeeded' || update.status === 'failed' || update.status === 'canceled') {
            this.releaseProgressStop(stop$);
          }
          return {
            kind: 'progress',
            percent: update.status === 'succeeded' ? 100 : update.progressPercent,
            message: update.message,
            rawStatus: update.status
          };
        }),
        catchError((): Observable<AnalysisRunEvent> => {
          this.releaseProgressStop(stop$);
          const lang = runChromeLang(language);
          return of<AnalysisRunEvent>({
            kind: 'status',
            message: runString(lang, 'runStarting', { type: analysisTypeLabelFor(lang, type) }),
          });
        }),
        // Whichever way this stream ends (terminal, error, or the OWNER discarding the run) the poll stops.
        // This `finalize` is the only release that covers every ending; the branches above only release
        // eagerly on terminal statuses.
        finalize(() => this.releaseProgressStop(stop$)),
      );
  }

  /**
   * Poll progress for an async job. When succeeded, fetch and emit the final result.
   * On failure/cancel, emit corresponding error/status events.
   */
  startProgressPollingForJob(
    bookId: string,
    chapterId: string,
    jobId: string,
    selectedAnalysisType: string | undefined,
    language: string
  ): Observable<AnalysisRunEvent> {
    if (!bookId || !chapterId) return EMPTY;
    const lang = runChromeLang(language);
    const typeLabel = analysisTypeLabelFor(lang, selectedAnalysisType);
    const stop$ = this.createProgressStop();
    return this.analysisProgressService
      .pollProgress(bookId, chapterId, jobId, stop$)
      .pipe(
        switchMap((p): Observable<AnalysisRunEvent> => {
          const update = this.handleProgressUpdate(p, language);
          const progressEvent: AnalysisRunEvent = {
            kind: 'progress',
            percent: update.status === 'succeeded' ? 100 : update.progressPercent,
            message: update.message,
            rawStatus: update.status
          };

          if (update.status === 'succeeded') {
            this.releaseProgressStop(stop$);
            return concat(
              of(progressEvent),
              this.loadFinalResultForJob(bookId, chapterId, jobId, language)
            );
          }
          if (update.status === 'failed' || update.status === 'canceled') {
            this.releaseProgressStop(stop$);
            if (update.status === 'failed') {
              const errorEvent: AnalysisRunEvent = {
                kind: 'error',
                message: runString(lang, 'runFailed', { type: typeLabel }),
              };
              return of(progressEvent, errorEvent);
            }
            return of(progressEvent);
          }
          return of(progressEvent);
        }),
        catchError((): Observable<AnalysisRunEvent> => {
          this.releaseProgressStop(stop$);
          return of<AnalysisRunEvent>({
            kind: 'status',
            message: runString(lang, 'runStarting', { type: typeLabel }),
          });
        }),
        // See the twin in `startProgressPollingIfNeeded`.
        finalize(() => this.releaseProgressStop(stop$)),
      );
  }

  /**
   * Fetch the final AnalysisResult for a completed async job, with a bounded read-after-write retry.
   *
   * The read fires the instant the poll reports `succeeded`, and `GET analysis-jobs/{jobId}` answers 404
   * while the job's row is not yet visible, which would report a failed run for a result that exists.
   * The server persists before marking the job Succeeded, but only inside one API process (a proxy, a
   * read replica or another persist path can still split the pair), so the retry stays.
   *  - ONLY 404 is retried ({@link isFinalResultNotFound}); anything else fails at once, and a 404 that
   *    outlives the budget still surfaces as `{ kind: 'error' }`.
   *  - Same budget as the panel's sibling read (`proofreadFinalizeMaxRetries` / `proofreadFinalizeRetryMs`).
   *  - `defer` re-invokes `getByJob` per attempt, so a retry is a new request. The budget is
   *    subscription-scoped, so a run never inherits a half-spent one, and it ends with the subscription.
   *  - A late success emits the ordinary `job-result`, so the panel's `resultBelongsToRunOrigin` guard
   *    still drops it after a chapter switch.
   */
  loadFinalResultForJob(
    bookId: string,
    chapterId: string,
    jobId: string,
    language: string
  ): Observable<AnalysisRunEvent> {
    return defer(() => this.analysisService.getByJob(bookId, chapterId, jobId)).pipe(
      retry({
        count: this.finalResultRetryMax,
        delay: (error: unknown) => isFinalResultNotFound(error)
          ? timer(this.finalResultRetryDelayMs)
          : throwError(() => error)
      }),
      map((result): AnalysisRunEvent => ({ kind: 'job-result', result })),
      catchError((): Observable<AnalysisRunEvent> =>
        of<AnalysisRunEvent>({
          kind: 'error',
          message: runString(runChromeLang(language), 'loadFinalResultFailed'),
          resultMayExist: true,
        })
      )
    );
  }

  /**
   * The message for a run that failed at the HTTP layer.
   *
   * The ONE deliberate exception to "every run string is localized": a `{ error: "..." }` body the API
   * sent is DATA, the only channel that says WHY this request was rejected (text too long, chapter has no
   * text, model unavailable), so it passes through verbatim. Localizing it needs a server-side error-CODE
   * contract. `err.message` is never used: it is Angular HttpClient's internal English string ("Http
   * failure response for ..."), never user copy, and would shadow the localized fallback.
   */
  private runFailureMessage(err: unknown, language: string): string {
    const serverDetail = (err as { error?: { error?: unknown } } | null | undefined)?.error?.error;
    if (typeof serverDetail === 'string' && serverDetail.trim()) return serverDetail;
    return runString(runChromeLang(language), 'analysisFailed');
  }

  private buildRequestBody(ctx: AnalysisRunContext, stream = false): RunAnalysisRequest {
    return {
      analysisType: ctx.selectedAnalysisType,
      language: ctx.language,
      stream
    };
  }
}
