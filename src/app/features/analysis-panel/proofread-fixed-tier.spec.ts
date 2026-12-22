/**
 * The chapter panel and a Proofread whose tier is fixed: Run is refused before the press when the server said the tier
 * is not set up, and a refusal that still arrives shows the server's sentence once and leaves the earlier result on
 * screen. A refusal re-reads the tier once, and the answer settles what is said about it. The orchestration and the tier
 * service are real; only the HTTP edge of the runs is stubbed.
 */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { HttpClientTestingModule, HttpTestingController, TestRequest } from '@angular/common/http/testing';
import { By } from '@angular/platform-browser';
import { EMPTY, NEVER, Observable, Subject, of, throwError } from 'rxjs';
import { AnalysisPanelComponent } from './analysis-panel.component';
import { AnalysisResultDto } from '../../core/models/analysis';
import { BookAiTierDto, BookAiTierTaskDto } from '../../core/models/book';
import { AnalysisProgressService } from '../../core/services/analysis-progress.service';
import { AnalysisService } from '../../core/services/analysis.service';
import { DocumentVersionService } from '../../core/services/document-version.service';
import { FeedbackService } from '../../core/services/feedback.service';
import { HebrewStyleService } from '../../core/services/hebrew-style.service';
import { JobRegistryService } from '../../core/services/job-registry.service';
import { StyleBaselineService } from '../../core/services/style-baseline.service';
import { proofreadString } from '../../core/i18n/proofread-strings';
import { TIER_TOGGLE_LABELS_HE, TierToggleComponent, proofreadUnavailableText } from '../../shared/tier-toggle/tier-toggle.component';

const SENTENCE = 'משפט הסירוב של השרת.';
const TEXT = 'הילד הלך אל הבית בערב';
const LONG_TEXT = `${TEXT} ${Array(600).fill('מילה').join(' ')}`;
const URL = '/api/books/book-1/ai-tier';

function tierDto(proofread: Partial<BookAiTierTaskDto>): BookAiTierDto {
  const base = { storedTier: null, effectiveTier: 'fast', thinkingReadiness: 'ready', fallbackActive: false, tierFixed: false } as const;
  return {
    bookId: 'book-1', tier: 'fast', thinkingReadiness: 'ready', fallbackActive: false, consentRequired: true,
    tasks: [
      { ...base, task: 'Proofread', effectiveTier: 'thinking', tierFixed: true, ...proofread },
      { ...base, task: 'LinguisticAnalysis' },
      { ...base, task: 'LineEdit', thinkingReadiness: 'taskNotEligible' },
    ],
  };
}

const EARLIER: AnalysisResultDto = {
  id: 'r-1', chapterId: 'chap-1', type: 'Proofread', analysisType: 'Proofread', status: 'Active',
  resultText: TEXT, createdAt: '2026-01-01T10:00:00Z', language: 'he',
  suggestions: [{
    id: 's-1', analysisResultId: 'r-1', originalText: 'הלך', suggestedText: 'הולך', startOffset: 5, endOffset: 8,
    reason: '', category: 'grammar', orderIndex: 0, outcome: 'Pending',
  }],
} as unknown as AnalysisResultDto;

describe('AnalysisPanelComponent: Proofread on a fixed tier', () => {
  let fixture: ComponentFixture<AnalysisPanelComponent>;
  let component: AnalysisPanelComponent;
  let http: HttpTestingController;
  let calls: string[];
  let history: AnalysisResultDto[];
  /** Stops a later history read from answering, so only the panel itself can bring the earlier cards back. */
  let historyStalled: boolean;
  let refusal: HttpErrorResponse;
  /** Holds the run's request open, so a spec decides when the refusal lands. */
  let dispatch: Subject<never> | null;

  beforeEach(async () => {
    calls = [];
    history = [EARLIER];
    historyStalled = false;
    dispatch = null;
    refusal = new HttpErrorResponse({
      status: 409, error: { error: SENTENCE, code: 'proofreadUnavailable', reason: 'routeNotConfigured' },
    });
    const refused = (name: string) => (): Observable<never> => {
      calls.push(name);
      return dispatch ?? throwError(() => refusal);
    };
    await TestBed.configureTestingModule({
      imports: [AnalysisPanelComponent, HttpClientTestingModule],
      providers: [
        { provide: FeedbackService, useValue: {} },
        { provide: AnalysisService, useValue: {
          getChunkThresholds: () => of({ proofreadChunkTargetWords: 500, lineEditChunkTargetWords: 1500 }),
          getHistory: () => historyStalled ? NEVER : of(history), updateSuggestionOutcome: () => EMPTY, explainSuggestion: () => NEVER,
          run: refused('analyze'), startAsync: refused('analysis-jobs'), getByJob: () => NEVER, runStream: () => NEVER,
        } },
        { provide: DocumentVersionService, useValue: { list: () => of([]), create: () => NEVER, get: () => NEVER } },
        { provide: AnalysisProgressService, useValue: { pollProgress: () => NEVER } },
        { provide: StyleBaselineService, useValue: { getStyleBaselineStatus: () => NEVER } },
        { provide: JobRegistryService, useValue: { track: () => undefined, jobById$: () => of(null), jobs$: of([]) } },
        { provide: HebrewStyleService, useValue: { watch: () => NEVER, readState: () => NEVER, setMode: () => NEVER, retryRead: () => undefined, landed$: NEVER } },
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AnalysisPanelComponent);
    component = fixture.componentInstance;
    spyOn(window, 'confirm').and.returnValue(true);
  });

  function mount(text = TEXT, type = 'Proofread'): void {
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.componentRef.setInput('bookLanguage', 'he');
    fixture.componentRef.setInput('chapterId', 'chap-1');
    fixture.componentRef.setInput('documentChapterId', 'chap-1');
    fixture.componentRef.setInput('documentText', text);
    component.selectedAnalysisType = type;
    fixture.detectChanges();
  }

  function answer(proofread: Partial<BookAiTierTaskDto>): void {
    http.expectOne(URL).flush(tierDto(proofread));
    fixture.detectChanges();
  }

  const root = () => fixture.nativeElement as HTMLElement;
  const runButton = () => root().querySelector<HTMLButtonElement>('.run-btn')!;
  const cards = () => root().querySelectorAll('app-suggestion-card').length;
  const occurrences = (s: string) => root().textContent!.split(s).length - 1;

  function run(): void {
    historyStalled = true;
    runButton().click();
    fixture.detectChanges();
  }

  it('not set up: Run is disabled for Proofread only, with the reason on every sub-tab and never twice', () => {
    mount();
    expect(runButton().disabled).withContext('nothing is known while the read is open').toBeFalse();
    answer({ thinkingReadiness: 'routeNotConfigured' });

    const reason = proofreadUnavailableText('he');
    expect(runButton().disabled).toBeTrue();
    expect(occurrences(reason)).toBe(1);
    component.runAnalysis();
    expect(calls).withContext('the handler refuses too').toEqual([]);
    expect(cards()).withContext('the earlier result stays').toBe(1);

    component.selectSubTab('history');
    fixture.detectChanges();
    expect(runButton().disabled).toBeTrue();
    expect(occurrences(reason)).toBe(1);

    component.onSelectAnalysisType('LineEdit');
    fixture.detectChanges();
    expect(runButton().disabled).toBeFalse();
  });

  it('ready, English-fast, an older API, and a failed read all leave Run enabled', () => {
    mount();
    answer({});
    expect(runButton().disabled).toBeFalse();
    for (const r of [{ effectiveTier: 'fast', thinkingReadiness: 'languageAlwaysFast' },
      { effectiveTier: 'fast', thinkingReadiness: 'routeNotConfigured', tierFixed: undefined }] as Partial<BookAiTierTaskDto>[]) {
      component.tierAnswer = tierDto(r);
      fixture.detectChanges();
      expect(runButton().disabled).withContext(JSON.stringify(r)).toBeFalse();
    }
    component.tierAnswer = tierDto({ thinkingReadiness: 'routeNotConfigured' });
    component.selectSubTab('history');
    fixture.detectChanges();
    expect(runButton().disabled).toBeTrue();
    component.selectSubTab('run');
    fixture.detectChanges();
    http.expectOne(URL).flush('x', { status: 500, statusText: 'err' });
    fixture.detectChanges();
    expect(runButton().disabled).withContext('the older answer is not trusted over a failed read').toBeFalse();
  });

  it('a book switch drops the previous book\'s answer', () => {
    mount();
    answer({ thinkingReadiness: 'routeNotConfigured' });
    fixture.componentRef.setInput('bookId', 'book-2');
    fixture.detectChanges();
    expect(runButton().disabled).toBeFalse();
  });

  for (const [name, text, route] of [['short', TEXT, 'analyze'], ['chunked', LONG_TEXT, 'analysis-jobs']] as const) {
    it(`a refused ${name} run: one request, the sentence once, no progress left, the earlier cards still there`, () => {
      mount(text);
      answer({});
      expect(cards()).withContext('precondition').toBe(1);
      run();

      expect(calls).toEqual([route]);
      expect(root().querySelector('.run-error')!.textContent!.trim()).toBe(SENTENCE);
      expect(occurrences(SENTENCE)).toBe(1);
      expect(component.isRunning).toBeFalse();
      expect(component.asyncJobInFlight).toBeFalse();
      expect(runButton().disabled).toBeFalse();
      expect(cards()).toBe(1);
      expect(root().textContent).not.toContain('אין צורך בשינויים');
      expect(root().querySelector('.run-duration')).withContext('the refused run\'s time is not the earlier result\'s').toBeNull();
    });
  }

  for (const type of ['LineEdit', 'LinguisticAnalysis']) {
    it(`a failed ${type} run leaves the earlier cards on screen too`, () => {
      history = [{
        ...EARLIER, type, analysisType: type,
        suggestions: EARLIER.suggestions!.map(s => ({ ...s, category: type === 'LineEdit' ? 'style' : 'consistency-tense' })),
      } as AnalysisResultDto];
      refusal = new HttpErrorResponse({ status: 500, error: {} });
      mount(TEXT, type);
      answer({});
      expect(cards()).withContext('precondition').toBe(1);
      run();
      expect(root().querySelector('.run-error')).not.toBeNull();
      expect(cards()).toBe(1);
      expect(root().querySelector('.run-duration')).toBeNull();
    });
  }

  it('a refused run on a chapter with no earlier result shows the sentence and no result', () => {
    history = [];
    mount();
    answer({});
    run();
    expect(occurrences(SENTENCE)).toBe(1);
    expect(cards()).toBe(0);
    expect(root().textContent).not.toContain('אין צורך בשינויים');
  });

  describe('the tier re-read after a refusal', () => {
    const NOT_SET_UP = { thinkingReadiness: 'routeNotConfigured' } as const;
    const REASON = proofreadUnavailableText('he');
    const ALWAYS = TIER_TOGGLE_LABELS_HE['fixedProofreadThinking'];
    const TRY_AGAIN = proofreadString('he', 'startFailed');
    const banner = () => root().querySelector('.run-error')?.textContent?.trim() ?? null;
    const reads = () => http.match((r) => r.url.endsWith('/ai-tier'));
    const toggle = () => fixture.debugElement.query(By.directive(TierToggleComponent)).componentInstance as TierToggleComponent;

    function read(): TestRequest {
      const open = reads();
      expect(open.length).withContext('one tier read').toBe(1);
      return open[0];
    }

    function flush(request: TestRequest, proofread: Partial<BookAiTierTaskDto>): void {
      request.flush(tierDto(proofread));
      fixture.detectChanges();
    }

    function set(inputs: Record<string, unknown>): void {
      for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
      fixture.detectChanges();
    }

    /** The tier answer read before the run says ready; the run is then refused. */
    function refuse(text = TEXT): TestRequest {
      runHeld(text);
      land();
      expect(banner()).toBe(SENTENCE);
      return read();
    }

    /** The run's request is open and the panel on screen shows the pre-refusal answer. */
    function runHeld(text = TEXT): void {
      dispatch = new Subject<never>();
      mount(text);
      answer({});
      run();
      expect(calls.length).toBe(1);
    }

    function land(): void {
      dispatch!.error(refusal);
      fixture.detectChanges();
    }

    for (const [name, text] of [['short', TEXT], ['chunked', LONG_TEXT]] as const) {
      it(`${name}, still not set up: Run is off, the reason is said once, by the tier line, and nothing runs`, () => {
        flush(refuse(text), NOT_SET_UP);
        expect(runButton().disabled).toBeTrue();
        expect(banner()).toBeNull();
        expect(occurrences(REASON)).toBe(1);
        expect(occurrences(ALWAYS)).toBe(0);
        expect(cards()).toBe(1);
        expect(calls.length).toBe(1);
        expect(reads().length).withContext('no chain').toBe(0);
      });

      it(`${name}, ready again: the refusal is gone, Run is on, and nothing runs by itself`, () => {
        flush(refuse(text), {});
        expect(occurrences(SENTENCE)).toBe(0);
        expect(banner()).toBe(TRY_AGAIN);
        expect(occurrences(ALWAYS)).toBe(1);
        expect(runButton().disabled).toBeFalse();
        expect(calls.length).toBe(1);
        expect(reads().length).toBe(0);
      });
    }

    it('not set up, then "Check again" says ready: no refusal comes back beside the good answer', () => {
      flush(refuse(), NOT_SET_UP);
      root().querySelector<HTMLButtonElement>('[data-testid="tier-toggle-check-again"]')!.click();
      flush(read(), {});
      expect(banner()).toBeNull();
      expect(runButton().disabled).toBeFalse();
      expect(occurrences(ALWAYS)).toBe(1);
    });

    it('a failed re-read keeps the sentence and the last known answer, and is not repeated', () => {
      refuse().flush('x', { status: 500, statusText: 'err' });
      fixture.detectChanges();
      expect(banner()).toBe(SENTENCE);
      expect(occurrences(ALWAYS)).toBe(1);
      expect(runButton().disabled).toBeFalse();
      expect(reads().length).toBe(0);
    });

    it('a readiness this client does not know keeps the server\'s sentence', () => {
      flush(refuse(), { thinkingReadiness: 'somethingNew' as BookAiTierTaskDto['thinkingReadiness'] });
      expect(banner()).toBe(SENTENCE);
    });

    it('refused from the History tab, where no tier line is mounted: Run learns it all the same', () => {
      mount();
      answer({});
      component.selectSubTab('history');
      fixture.detectChanges();
      dispatch = new Subject<never>();
      run();
      land();
      flush(read(), NOT_SET_UP);
      expect(runButton().disabled).toBeTrue();
      expect(banner()).toBeNull();
      expect(occurrences(REASON)).toBe(1);
    });

    it('any other failure reads no tier', () => {
      refusal = new HttpErrorResponse({ status: 409, error: { error: SENTENCE, code: 'other' } });
      mount();
      answer({});
      run();
      expect(banner()).toBe(SENTENCE);
      expect(reads().length).toBe(0);
    });

    it('a second refusal: one read of its own, which replaces the open one', () => {
      const first = refuse();
      dispatch = new Subject<never>();
      run();
      land();
      expect(first.cancelled).toBeTrue();
      flush(read(), NOT_SET_UP);
      expect(banner()).toBeNull();
      expect(calls.length).toBe(2);
      expect(reads().length).toBe(0);
    });

    it('"Check again" pressed during the re-read: the newer answer settles the refusal, whichever lands first', () => {
      const own = refuse();
      toggle().checkAgain();
      const newer = read();
      flush(own, {});
      expect(banner()).withContext('a superseded answer settles nothing').toBe(SENTENCE);
      flush(newer, NOT_SET_UP);
      expect(banner()).toBeNull();
      expect(runButton().disabled).toBeTrue();
    });

    it('"Check again" pressed during the re-read and answered first: the re-read ends with it', () => {
      const own = refuse();
      toggle().checkAgain();
      flush(read(), NOT_SET_UP);
      expect(own.cancelled).toBeTrue();
      expect(banner()).toBeNull();
      expect(runButton().disabled).toBeTrue();
    });

    it('a refusal that lands while "Check again" is open: the older answer does not settle it', () => {
      runHeld();
      toggle().checkAgain();
      const older = read();
      land();
      const own = read();
      flush(older, {});
      expect(banner()).toBe(SENTENCE);
      flush(own, NOT_SET_UP);
      expect(banner()).toBeNull();
      expect(runButton().disabled).toBeTrue();
      expect(toggle().checking).toBeFalse();
    });

    it('refused while the panel\'s first tier read is still open: that older answer does not settle it', () => {
      dispatch = new Subject<never>();
      mount();
      const first = read();
      run();
      land();
      const own = read();
      flush(first, {});
      expect(banner()).toBe(SENTENCE);
      flush(own, NOT_SET_UP);
      expect(banner()).toBeNull();
      expect(occurrences(REASON)).toBe(1);
    });

    it('a book switch drops the re-read, and its answer reaches neither book', () => {
      const own = refuse();
      set({ bookId: 'book-2' });
      expect(own.cancelled).toBeTrue();
      expect(component.tierAnswer).toBeNull();
      expect(banner()).toBeNull();
      expect(read().request.url).toContain('book-2');
    });

    it('a language switch drops the re-read and the refusal, and reads for the new language', () => {
      const own = refuse();
      set({ bookLanguage: 'en' });
      expect(own.cancelled).toBeTrue();
      expect(banner()).toBeNull();
      flush(read(), { effectiveTier: 'fast', thinkingReadiness: 'languageAlwaysFast' });
      expect(banner()).toBeNull();
      expect(runButton().disabled).toBeFalse();
    });

    it('another type picked during the re-read: the refusal is settled for the return to Proofread', () => {
      const own = refuse();
      component.onSelectAnalysisType('LineEdit');
      fixture.detectChanges();
      flush(own, NOT_SET_UP);
      expect(runButton().disabled).toBeFalse();
      component.onSelectAnalysisType('Proofread');
      fixture.detectChanges();
      expect(banner()).toBeNull();
      expect(occurrences(REASON)).toBe(1);
    });

    for (const [name, proofread, expected] of [
      ['not set up', NOT_SET_UP, null], ['ready', {}, TRY_AGAIN],
      ['always fast', { effectiveTier: 'fast', thinkingReadiness: 'languageAlwaysFast' }, TRY_AGAIN],
    ] as Array<[string, Partial<BookAiTierTaskDto>, string | null]>) {
      it(`refused after a chapter switch, ${name}: read at once, and settled before the author returns`, () => {
        runHeld();
        set({ chapterId: 'chap-2', documentChapterId: 'chap-2' });
        land();
        expect(banner()).toBeNull();
        flush(read(), proofread);
        expect(banner()).withContext('the other chapter hears nothing').toBeNull();
        set({ chapterId: 'chap-1', documentChapterId: 'chap-1' });
        expect(banner()).toBe(expected);
        expect(reads().length).withContext('one read per refusal').toBe(0);
      });
    }

    it('refused after a book switch: the return reads that book, and the answer settles the refusal', () => {
      runHeld();
      set({ bookId: 'book-2', chapterId: 'chap-9', documentChapterId: 'chap-9' });
      flush(read(), {});
      land();
      expect(reads().length).withContext('the book on screen was not refused').toBe(0);
      component.onTierRead(tierDto({})); // this book's answer says nothing about the refused one
      set({ bookId: 'book-1', chapterId: 'chap-1', documentChapterId: 'chap-1' });
      expect(banner()).toBe(SENTENCE);
      flush(read(), NOT_SET_UP);
      expect(banner()).toBeNull();
      expect(occurrences(REASON)).toBe(1);
    });

    it('a panel mounted again before the refusal lands reads the tier when it does', () => {
      runHeld();
      fixture.destroy();
      fixture = TestBed.createComponent(AnalysisPanelComponent);
      component = fixture.componentInstance;
      mount();
      flush(read(), {});
      land();
      expect(banner()).toBe(SENTENCE);
      flush(read(), NOT_SET_UP);
      expect(banner()).toBeNull();
      expect(runButton().disabled).toBeTrue();
      expect(calls.length).toBe(1);
    });

    it('a panel mounted after the refusal landed: its first read is the only one', () => {
      runHeld();
      fixture.destroy();
      dispatch!.error(refusal);
      expect(reads().length).toBe(0);
      fixture = TestBed.createComponent(AnalysisPanelComponent);
      component = fixture.componentInstance;
      mount();
      expect(banner()).toBe(SENTENCE);
      flush(read(), NOT_SET_UP);
      expect(banner()).toBeNull();
    });

    it('leaving the panel drops the re-read', () => {
      const own = refuse();
      fixture.destroy();
      expect(own.cancelled).toBeTrue();
      expect(reads().length).toBe(0);
    });
  });
});
