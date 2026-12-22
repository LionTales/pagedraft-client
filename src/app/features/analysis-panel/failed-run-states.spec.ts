/**
 * A run that ends in an error, and what the Run tab shows afterwards. The panel, its tabs and cards and the run
 * orchestration are real; the HTTP edge is held open, so a spec decides which answer lands first.
 */
import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { HttpClientTestingModule } from '@angular/common/http/testing';
import { By } from '@angular/platform-browser';
import { BehaviorSubject, EMPTY, NEVER, Observable, Subject, of } from 'rxjs';

import { AnalysisPanelComponent } from './analysis-panel.component';
import { SuggestionCardComponent } from './suggestion-card.component';
import { AnalysisProgressDto, AnalysisResultDto } from '../../core/models/analysis';
import {
  AnalysisRunContext, AnalysisRunEvent, AnalysisRunOrchestrationService, RUN_START_BUDGET_MS,
} from '../../core/services/analysis-run-orchestration.service';
import { AnalysisProgressService } from '../../core/services/analysis-progress.service';
import { AnalysisService } from '../../core/services/analysis.service';
import { DocumentVersionService } from '../../core/services/document-version.service';
import { FeedbackService } from '../../core/services/feedback.service';
import { HebrewStyleService } from '../../core/services/hebrew-style.service';
import { JobRegistryService, TrackedJob } from '../../core/services/job-registry.service';
import { StyleBaselineService } from '../../core/services/style-baseline.service';
import { runString } from '../../core/i18n/run-strings';

const SHORT = 'alpha beta gamma';
/** Above both chunk thresholds, so Proofread and LineEdit go through the job route. */
const LONG = `${SHORT} ${Array(1600).fill('word').join(' ')}`;
const NO_CHANGES = 'No changes needed';
const FINAL_READ_FAILED = runString('en', 'loadFinalResultFailed');

const httpError = (status: number, error: unknown = null) => new HttpErrorResponse({ status, error });

function resultOf(id: string, type: string, minute: number, word: string): AnalysisResultDto {
  return {
    id, chapterId: 'c', type, analysisType: type, status: 'Active', language: 'en',
    createdAt: `2026-01-01T00:0${minute}:00Z`, resultText: type === 'Proofread' ? SHORT : '{"suggestions":[]}',
    suggestions: [{
      id: `${id}-card`, analysisResultId: id, originalText: word, suggestedText: `${word}X`,
      startOffset: LONG.indexOf(word), endOffset: LONG.indexOf(word) + word.length, orderIndex: 0, outcome: null,
      category: type === 'LinguisticAnalysis' ? 'consistency-tense' : 'word',
    }],
  } as unknown as AnalysisResultDto;
}

/** Everything the panel and the orchestration send out, one open Subject per call. */
class Edge {
  runs: Subject<AnalysisResultDto>[] = [];
  starts: Subject<{ jobId: string }>[] = [];
  polls: Subject<AnalysisProgressDto>[] = [];
  finals: Subject<AnalysisResultDto>[] = [];
  histories: Subject<AnalysisResultDto[]>[] = [];
  streams: Subject<string>[] = [];
  writes: string[] = [];
  jobs = new BehaviorSubject<TrackedJob[]>([]);

  providers() {
    const open = <T>(calls: Subject<T>[]) => (): Observable<T> => {
      const call = new Subject<T>();
      calls.push(call);
      return call;
    };
    return [
      { provide: FeedbackService, useValue: {} },
      { provide: AnalysisService, useValue: {
        getChunkThresholds: () => NEVER, run: open(this.runs), startAsync: open(this.starts), getByJob: open(this.finals),
        getHistory: open(this.histories), runStream: open(this.streams), explainSuggestion: () => NEVER,
        updateSuggestionOutcome: (_b: string, _c: string, id: string, outcome: string) => {
          this.writes.push(`${id}:${outcome}`);
          return EMPTY;
        },
      } },
      { provide: AnalysisProgressService, useValue: { pollProgress: open(this.polls) } },
      { provide: DocumentVersionService, useValue: { list: () => of([]) } },
      { provide: StyleBaselineService, useValue: { getStyleBaselineStatus: () => NEVER } },
      { provide: HebrewStyleService, useValue: { watch: () => NEVER, readState: () => NEVER, landed$: NEVER } },
      { provide: JobRegistryService, useValue: {
        jobs$: this.jobs, jobById$: () => of(null),
        track: (_kind: string, bookId: string, id: string, meta: Partial<TrackedJob>) =>
          this.jobs.next([{ id, kind: 'proofread', bookId, status: 'running', ...meta } as TrackedJob]),
      } },
    ];
  }

  registryEnds(status: 'succeeded' | 'failed'): void {
    this.jobs.next(this.jobs.value.map(j => ({ ...j, status })));
  }
}

const progress = (status: string) => ({ status, totalChunks: 0, completedChunks: 0 }) as unknown as AnalysisProgressDto;

describe('Analysis panel after a failed run', () => {
  let edge: Edge;
  let fixture: ComponentFixture<AnalysisPanelComponent>;
  let panel: AnalysisPanelComponent;

  beforeEach(() => {
    edge = new Edge();
    TestBed.configureTestingModule({
      imports: [AnalysisPanelComponent, HttpClientTestingModule], providers: edge.providers(),
    });
    spyOn(window, 'confirm').and.returnValue(true);
  });

  const text = () => (fixture.nativeElement as HTMLElement).textContent!;
  const banner = () => (fixture.nativeElement as HTMLElement).querySelector('.run-error')?.textContent?.trim() ?? null;
  const cards = () => fixture.debugElement.queryAll(By.directive(SuggestionCardComponent));
  const ids = () => cards().map(d => (d.componentInstance as SuggestionCardComponent).suggestion.id);
  const hasRunTime = () => !!(fixture.nativeElement as HTMLElement).querySelector('.run-duration');

  function show(inputs: Record<string, unknown>): void {
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
  }

  /** The newest history read answers. */
  function history(...rows: AnalysisResultDto[]): void {
    edge.histories.at(-1)!.next(rows);
    fixture.detectChanges();
  }

  function open(type: string, documentText: string, ...rows: AnalysisResultDto[]): void {
    fixture = TestBed.createComponent(AnalysisPanelComponent);
    panel = fixture.componentInstance;
    panel.selectedAnalysisType = type;
    show({ bookId: 'b', chapterId: 'c', bookLanguage: 'en', documentChapterId: 'c', documentText });
    history(...rows);
  }

  /** Run stays off while the registry holds the previous job as running, so that job ends first. */
  function run(): void {
    edge.registryEnds('succeeded');
    panel.lastRunDurationLabel = '9 s'; // an earlier run's time, which no failure may leave on screen
    panel.runAnalysis();
    fixture.detectChanges();
    expect(panel.isRunning).withContext('the run started').toBeTrue();
  }

  /** A job run up to its last step: the server finished and the final read is open. */
  function runToFinalRead(): void {
    run();
    edge.starts.at(-1)!.next({ jobId: `job-${edge.starts.length}` });
    edge.starts.at(-1)!.complete();
    edge.polls.at(-1)!.next(progress('succeeded'));
    edge.polls.at(-1)!.complete();
    fixture.detectChanges();
  }

  function failFinalRead(): void {
    edge.finals.at(-1)!.error(httpError(500));
    fixture.detectChanges();
  }

  function select(type: string): void {
    panel.onSelectAnalysisType(type);
    fixture.detectChanges();
  }

  function dismissFirst(): void {
    (cards()[0].nativeElement.querySelector('.btn-dismiss') as HTMLButtonElement).click();
    fixture.detectChanges();
  }

  for (const type of ['Proofread', 'LineEdit', 'LinguisticAnalysis']) {
    it(`${type}, final read lost: the earlier cards stay away until history answers, then the new result's cards show`, () => {
      const old = resultOf('old', type, 1, 'alpha');
      open(type, LONG, old);
      expect(ids()).toEqual(['old-card']);
      runToFinalRead();
      const reads = edge.histories.length;
      failFinalRead();

      expect(edge.histories.length).withContext('one history read').toBe(reads + 1);
      expect(banner()).toBe(FINAL_READ_FAILED);
      expect(ids()).toEqual([]);
      expect(text()).not.toContain(NO_CHANGES);

      history(resultOf('new', type, 2, 'beta'), { ...old, status: 'Superseded' });
      expect(ids()).toEqual(['new-card']);
      expect(hasRunTime()).toBeFalse();
      dismissFirst();
      expect(edge.writes).toEqual(['new-card:Dismissed']);
    });

    it(`${type}, history fails too: the earlier cards come back, and the next read that finds the new result replaces them`, () => {
      const old = resultOf('old', type, 1, 'alpha');
      open(type, LONG, old);
      runToFinalRead();
      failFinalRead();
      edge.histories.at(-1)!.error(httpError(500));
      fixture.detectChanges();

      expect(ids()).toEqual(['old-card']);
      expect(hasRunTime()).toBeFalse();
      expect(banner()).toBe(FINAL_READ_FAILED);

      panel.onKtivModeChanged();
      history(resultOf('new', type, 2, 'beta'), old);
      expect(ids()).toEqual(['new-card']);
      dismissFirst();
      expect(edge.writes).toEqual(['new-card:Dismissed']);
    });
  }

  it('history has no new result: the earlier cards come back, with nothing at all in the answer too', () => {
    const old = resultOf('old', 'Proofread', 1, 'alpha');
    open('Proofread', LONG, old);
    runToFinalRead();
    failFinalRead();
    history(old);
    expect(ids()).toEqual(['old-card']);

    runToFinalRead();
    failFinalRead();
    history();
    expect(ids()).toEqual(['old-card']);
  });

  it('the registry reports the end first: its read shows the new cards and the failure keeps them, same instances', () => {
    const old = resultOf('old', 'Proofread', 1, 'alpha');
    const fresh = resultOf('new', 'Proofread', 2, 'beta');
    open('Proofread', LONG, old);
    runToFinalRead();
    edge.registryEnds('succeeded');
    history(fresh, old);
    expect(ids()).toEqual(['new-card']);
    const [card] = cards();

    failFinalRead();
    expect(ids()).toEqual(['new-card']);
    history({ ...fresh, suggestions: fresh.suggestions!.map(s => ({ ...s })) }, old);
    expect(cards()[0].componentInstance).toBe(card.componentInstance);
    expect(banner()).toBe(FINAL_READ_FAILED);
  });

  it('the registry reports the end last: no second read, and the new cards stay', () => {
    const old = resultOf('old', 'Proofread', 1, 'alpha');
    open('Proofread', LONG, old);
    runToFinalRead();
    failFinalRead();
    history(resultOf('new', 'Proofread', 2, 'beta'), old);
    const reads = edge.histories.length;
    edge.registryEnds('succeeded');
    fixture.detectChanges();
    expect(edge.histories.length).toBe(reads);
    expect(ids()).toEqual(['new-card']);
  });

  it('a chapter switch before the failure: nothing on the other chapter, the failure and the new cards on return', () => {
    const old = resultOf('old', 'Proofread', 1, 'alpha');
    open('Proofread', LONG, old);
    runToFinalRead();
    show({ chapterId: 'c2', documentChapterId: 'c2' });
    history();
    const reads = edge.histories.length;
    failFinalRead();
    expect([banner(), ids().length, edge.histories.length]).toEqual([null, 0, reads]);

    show({ chapterId: 'c', documentChapterId: 'c' });
    expect(banner()).toBe(FINAL_READ_FAILED);
    history(resultOf('new', 'Proofread', 2, 'beta'), old);
    expect(ids()).toEqual(['new-card']);
  });

  it('a chapter switch while history loads: its late answer does not reach the other chapter', () => {
    const old = resultOf('old', 'Proofread', 1, 'alpha');
    open('Proofread', LONG, old);
    runToFinalRead();
    failFinalRead();
    const abandoned = edge.histories.at(-1)!;
    show({ chapterId: 'c2', documentChapterId: 'c2' });
    expect(panel.runOutcomePending).toBeFalse();
    abandoned.next([resultOf('new', 'Proofread', 2, 'beta')]);
    history();
    expect([banner(), ids().length]).toEqual([null, 0]);
  });

  it('a job that fails after a chapter switch leaves no message on the other chapter', () => {
    open('Proofread', LONG);
    run();
    edge.starts[0].next({ jobId: 'job-1' });
    show({ chapterId: 'c2', documentChapterId: 'c2' });
    edge.polls[0].next(progress('failed'));
    fixture.detectChanges();
    expect(banner()).toBeNull();
    show({ chapterId: 'c', documentChapterId: 'c' });
    expect(banner()).toBe(runString('en', 'runFailed', { type: 'Proofread' }));
  });

  it('shows the failure only under the type that ran, also after a switch and back, and keeps the new cards', () => {
    const rows = [resultOf('old', 'Proofread', 1, 'alpha'), resultOf('line', 'LineEdit', 1, 'gamma')];
    open('Proofread', LONG, ...rows);
    runToFinalRead();
    failFinalRead();
    select('LineEdit');
    expect(banner()).toBeNull();
    expect(ids()).toEqual(['line-card']);

    history(resultOf('new', 'Proofread', 2, 'beta'), ...rows);
    expect(ids()).toEqual(['line-card']);
    select('Proofread');
    expect(banner()).toBe(FINAL_READ_FAILED);
    expect(ids()).toEqual(['new-card']);
  });

  it('a failure that lands while another type is selected waits for its own type', () => {
    const rows = [resultOf('old', 'Proofread', 1, 'alpha'), resultOf('line', 'LineEdit', 1, 'gamma')];
    open('Proofread', LONG, ...rows);
    runToFinalRead();
    select('LineEdit');
    edge.finals.at(-1)!.error(httpError(500));
    fixture.detectChanges();
    expect(banner()).toBeNull();
    expect(ids()).toEqual(['line-card']);
    select('Proofread');
    expect(banner()).toBe(FINAL_READ_FAILED);
  });

  it('a second run refused while history loads: the late answer still replaces the earlier cards', () => {
    const old = resultOf('old', 'Proofread', 1, 'alpha');
    open('Proofread', LONG, old);
    runToFinalRead();
    failFinalRead();
    run();
    expect(banner()).toBeNull();
    edge.starts.at(-1)!.error(httpError(409, { error: 'Refused.', code: 'proofreadUnavailable' }));
    fixture.detectChanges();
    expect(banner()).toBe('Refused.');
    expect(ids()).toEqual(['old-card']);

    history(resultOf('new', 'Proofread', 2, 'beta'), old);
    expect(ids()).toEqual(['new-card']);
  });

  it('a second run while history loads: the read answers mid-run or after the result, and the last result wins', () => {
    const old = resultOf('old', 'Proofread', 1, 'alpha');
    const fresh = resultOf('new', 'Proofread', 2, 'beta');
    for (const readFirst of [true, false]) {
      open('Proofread', LONG, old);
      runToFinalRead();
      failFinalRead();
      const read = edge.histories.at(-1)!;
      runToFinalRead();
      if (readFirst) read.next([fresh, old]);
      edge.finals.at(-1)!.next(resultOf('third', 'Proofread', 3, 'gamma'));
      edge.finals.at(-1)!.complete();
      if (!readFirst) read.next([fresh, old]);
      fixture.detectChanges();
      expect(ids()).withContext(`read first: ${readFirst}`).toEqual(['third-card']);
      expect(banner()).toBeNull();
      expect(hasRunTime()).toBeTrue();
      fixture.destroy();
      edge.jobs.next([]);
    }
  });

  it('a history failure during a second run brings no card back under that run', () => {
    open('Proofread', LONG, resultOf('old', 'Proofread', 1, 'alpha'));
    runToFinalRead();
    failFinalRead();
    run();
    edge.histories.at(-1)!.error(httpError(500));
    fixture.detectChanges();
    expect(ids()).toEqual([]);
  });

  it('no answer within the start budget: history is asked, and the run\'s own late result still wins', fakeAsync(() => {
    const old = resultOf('old', 'Proofread', 1, 'alpha');
    open('Proofread', SHORT, old);
    run();
    const reads = edge.histories.length;
    tick(RUN_START_BUDGET_MS);
    fixture.detectChanges();
    expect(edge.histories.length).toBe(reads + 1);
    expect(ids()).toEqual([]);
    history(old);
    expect(ids()).toEqual(['old-card']);
    expect(hasRunTime()).toBeFalse();

    edge.runs[0].next(resultOf('new', 'Proofread', 2, 'beta'));
    fixture.detectChanges();
    expect(ids()).toEqual(['new-card']);
    expect(banner()).toBeNull();
    expect(hasRunTime()).toBeTrue();
  }));

  for (const [name, error] of [
    ['a refusal', httpError(409, { error: 'Refused.', code: 'proofreadUnavailable' })],
    ['a 500', httpError(500, {})],
  ] as const) {
    it(`${name} puts the earlier cards back at once, without a read and without a run time`, () => {
      open('Proofread', SHORT, resultOf('old', 'Proofread', 1, 'alpha'));
      const reads = edge.histories.length;
      run();
      edge.runs[0].error(error);
      fixture.detectChanges();
      expect(ids()).toEqual(['old-card']);
      expect(edge.histories.length).toBe(reads);
      expect(hasRunTime()).toBeFalse();
    });
  }

  it('a job that failed puts the earlier cards back without a run time', () => {
    open('Proofread', LONG, resultOf('old', 'Proofread', 1, 'alpha'));
    run();
    edge.starts[0].next({ jobId: 'job-1' });
    edge.polls[0].next(progress('failed'));
    fixture.detectChanges();
    expect(ids()).toEqual(['old-card']);
    expect(hasRunTime()).toBeFalse();
  });

  it('while an accepted correction is awaited: the same result keeps its card instances, a new one replaces them', () => {
    const second = resultOf('old-2', 'Proofread', 1, 'gamma').suggestions![0];
    const old = resultOf('old', 'Proofread', 1, 'alpha');
    old.suggestions = [...old.suggestions!, second];
    open('Proofread', LONG, old);
    const ranges: unknown[][] = [];
    panel.suggestionRangesChange.subscribe(r => ranges.push(r));
    (cards()[0].nativeElement.querySelector('.btn-accept') as HTMLButtonElement).click();
    fixture.detectChanges();
    const [kept] = cards();

    panel.onKtivModeChanged();
    history({ ...old, suggestions: old.suggestions.map(s => ({ ...s })) });
    expect(ids()).toEqual(['old-2-card']);
    expect(cards()[0].componentInstance).toBe(kept.componentInstance);

    panel.onKtivModeChanged();
    history(resultOf('new', 'Proofread', 2, 'beta'), old);
    expect(ids()).toEqual(['new-card']);
    expect(ranges.flat()).withContext('no range before the text arrives').toEqual([]);

    const corrected = LONG.replace('alpha', 'alphaX');
    show({ documentText: corrected });
    const s = panel.proofreadSuggestions[0];
    expect(corrected.slice(s.startOffset!, s.endOffset!)).toBe('beta');
    expect(ranges.at(-1)!.length).toBe(1);
    expect(edge.writes).toEqual(['old-card:Accepted']);
  });
});

describe('AnalysisRunOrchestrationService: which failures may have left a new result', () => {
  let edge: Edge;
  let service: AnalysisRunOrchestrationService;

  beforeEach(() => {
    edge = new Edge();
    TestBed.configureTestingModule({ providers: edge.providers() });
    service = TestBed.inject(AnalysisRunOrchestrationService);
  });

  const ctx = (documentText = SHORT): AnalysisRunContext => ({
    bookId: 'b', chapterId: 'c', sceneId: null, selectedAnalysisType: 'Proofread', language: 'en', documentText,
  });

  function verdictOf(events: AnalysisRunEvent[]): boolean {
    const errors = events.filter(e => e.kind === 'error') as Extract<AnalysisRunEvent, { kind: 'error' }>[];
    expect(errors.length).toBe(1);
    return errors[0].resultMayExist === true;
  }

  function listen(run$: Observable<AnalysisRunEvent>): AnalysisRunEvent[] {
    const events: AnalysisRunEvent[] = [];
    run$.subscribe(e => events.push(e));
    return events;
  }

  for (const [name, error, expected] of [
    ['no connection', httpError(0), true],
    ['a success that could not be read', httpError(200), true],
    ['a gateway timeout', httpError(504, '<html></html>'), true],
    ['a gateway 502', httpError(502), true],
    ['the API\'s own 502', httpError(502, { error: 'The model did not answer.' }), false],
    ['a 500', httpError(500, {}), false],
    ['a 400', httpError(400, { error: 'too long' }), false],
    ['a refusal', httpError(409, { error: 'Refused.', code: 'proofreadUnavailable' }), false],
  ] as [string, HttpErrorResponse, boolean][]) {
    it(`sync run, ${name}: ${expected}`, () => {
      const events = listen(service.doRunAnalysisSync(ctx()));
      edge.runs[0].error(error);
      expect(verdictOf(events)).toBe(expected);
    });
  }

  it('a refused dispatch: false', () => {
    const events = listen(service.doRunAnalysisAsyncJob(ctx(LONG)));
    edge.starts[0].error(httpError(409, { error: 'Refused.', code: 'proofreadUnavailable' }));
    expect(verdictOf(events)).toBeFalse();
  });

  it('a job the server reports as failed: false', () => {
    const events = listen(service.startProgressPollingForJob('b', 'c', 'job-1', 'Proofread', 'en'));
    edge.polls[0].next(progress('failed'));
    expect(verdictOf(events)).toBeFalse();
  });

  it('a finished job whose result could not be read: true', () => {
    const events = listen(service.loadFinalResultForJob('b', 'c', 'job-1', 'en'));
    edge.finals[0].error(httpError(500));
    expect(verdictOf(events)).toBeTrue();
  });

  it('the start budget: true', fakeAsync(() => {
    const events = listen(service.runAnalysisAfterSave(ctx()));
    tick(RUN_START_BUDGET_MS);
    expect(verdictOf(events)).toBeTrue();
  }));

  it('a run replaced by another start: true', () => {
    const events = listen(service.startRun(ctx()));
    service.startRun({ ...ctx(), chapterId: 'c2' });
    expect(verdictOf(events)).toBeTrue();
  });

  it('a lost stream: true', () => {
    const events = listen(service.doRunStreaming(ctx()));
    edge.streams[0].error(new TypeError('network'));
    expect(verdictOf(events)).toBeTrue();
  });
});
