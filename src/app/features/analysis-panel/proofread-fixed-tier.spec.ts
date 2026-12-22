/**
 * The chapter panel and a Proofread whose tier is fixed: Run is refused before the press when the server said the tier
 * is not set up, and a refusal that still arrives shows the server's sentence once and leaves the earlier result on
 * screen. The orchestration and the tier service are real; only the HTTP edge of the runs is stubbed.
 */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { EMPTY, NEVER, of, throwError } from 'rxjs';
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
import { proofreadUnavailableText } from '../../shared/tier-toggle/tier-toggle.component';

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

  beforeEach(async () => {
    calls = [];
    history = [EARLIER];
    historyStalled = false;
    refusal = new HttpErrorResponse({
      status: 409, error: { error: SENTENCE, code: 'proofreadUnavailable', reason: 'routeNotConfigured' },
    });
    const refused = (name: string) => () => {
      calls.push(name);
      return throwError(() => refusal);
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
});
