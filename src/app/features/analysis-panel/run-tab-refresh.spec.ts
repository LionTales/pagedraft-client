import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpClientTestingModule } from '@angular/common/http/testing';
import { By } from '@angular/platform-browser';
import { BehaviorSubject, NEVER, Observable, Subject, of } from 'rxjs';

import { AnalysisPanelComponent } from './analysis-panel.component';
import { SuggestionCardComponent } from './suggestion-card.component';
import { AnalysisResultDto, SuggestionOutcome } from '../../core/models/analysis';
import { AnalysisService } from '../../core/services/analysis.service';
import { DocumentVersionService } from '../../core/services/document-version.service';
import { FeedbackService } from '../../core/services/feedback.service';
import { HebrewStyleService } from '../../core/services/hebrew-style.service';
import { JobRegistryService } from '../../core/services/job-registry.service';
import { StyleBaselineService } from '../../core/services/style-baseline.service';
import { ApplyCorrectionEvent } from '../language-engine/issue-panel.component';

const TEXT = 'alpha beta gamma delta';
const WORDS = ['alpha', 'beta', 'gamma', 'delta'];
type Outcomes = Partial<Record<string, SuggestionOutcome>>;

function resultOf(type: string, outcomes: Outcomes = {}, id = `r-${type}`, minute = 1): AnalysisResultDto {
  return {
    id, chapterId: 'c', type, analysisType: type, status: 'Active', language: 'en',
    createdAt: `2026-01-01T00:0${minute}:00Z`, resultText: type === 'Proofread' ? TEXT : '{"suggestions":[]}',
    suggestions: WORDS.map((word, orderIndex) => ({
      id: word, analysisResultId: id, originalText: word, suggestedText: `${word}X`, orderIndex,
      startOffset: TEXT.indexOf(word), endOffset: TEXT.indexOf(word) + word.length,
      outcome: outcomes[word] ?? null, category: type === 'LinguisticAnalysis' ? 'consistency-tense' : 'word',
    })),
  } as unknown as AnalysisResultDto;
}

describe('The Run tab when its result is read again', () => {
  let fixture: ComponentFixture<AnalysisPanelComponent>;
  let panel: AnalysisPanelComponent;
  let histories: Subject<AnalysisResultDto[]>[];
  let runs: Subject<AnalysisResultDto>[];
  let streams: Subject<string>[];
  let patches: { id: string; outcome: string; answer: Subject<void> }[];

  beforeEach(() => {
    [histories, runs, streams, patches] = [[], [], [], []];
    const open = <T>(calls: Subject<T>[]) => (): Observable<T> => {
      const call = new Subject<T>();
      calls.push(call);
      return call;
    };
    TestBed.configureTestingModule({
      imports: [AnalysisPanelComponent, HttpClientTestingModule],
      providers: [
        { provide: FeedbackService, useValue: {} },
        { provide: AnalysisService, useValue: {
          getChunkThresholds: () => NEVER, getHistory: open(histories), run: open(runs), runStream: open(streams),
          updateSuggestionOutcome: (_b: string, _c: string, id: string, outcome: string) => {
            const answer = new Subject<void>();
            patches.push({ id, outcome, answer });
            return answer;
          },
        } },
        { provide: DocumentVersionService, useValue: { list: () => of([]) } },
        { provide: StyleBaselineService, useValue: { getStyleBaselineStatus: () => NEVER } },
        { provide: HebrewStyleService, useValue: { watch: () => NEVER, readState: () => NEVER, landed$: NEVER } },
        { provide: JobRegistryService, useValue: { jobs$: new BehaviorSubject([]), jobById$: () => of(null), track: () => undefined } },
      ],
    });
    spyOn(window, 'confirm').and.returnValue(true);
  });

  function show(inputs: Record<string, unknown>): void {
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
  }

  /** The newest history read answers. */
  function history(...rows: AnalysisResultDto[]): void {
    histories.at(-1)!.next(rows);
    fixture.detectChanges();
  }

  function open(type: string, ...rows: AnalysisResultDto[]): void {
    fixture = TestBed.createComponent(AnalysisPanelComponent);
    panel = fixture.componentInstance;
    panel.selectedAnalysisType = type;
    show({ bookId: 'b', chapterId: 'c', bookLanguage: 'en', documentChapterId: 'c', documentText: TEXT });
    history(...rows);
  }

  const cards = () => fixture.debugElement.queryAll(By.directive(SuggestionCardComponent))
    .map(d => d.componentInstance as SuggestionCardComponent);
  const ids = () => cards().map(c => c.suggestion.id);

  function press(button: 'accept' | 'dismiss', id: string): void {
    const card = fixture.debugElement.queryAll(By.directive(SuggestionCardComponent))
      .find(d => (d.componentInstance as SuggestionCardComponent).suggestion.id === id)!;
    (card.nativeElement.querySelector(`.btn-${button}`) as HTMLButtonElement).click();
    fixture.detectChanges();
  }

  function answerPatches(outcome: string): void {
    for (const p of patches.filter(x => x.outcome === outcome)) {
      p.answer.next();
      p.answer.complete();
    }
  }

  for (const type of ['Proofread', 'LineEdit', 'LinguisticAnalysis']) {
    it(`${type}: a reverted suggestion returns in its place, and the other cards stay the same instances`, () => {
      open(type, resultOf(type, { beta: 'Accepted' }));
      expect(ids()).toEqual(['alpha', 'gamma', 'delta']);
      const before = cards();

      panel.markSuggestionReverted(`r-${type}`, 'beta', 'betaX', 'beta');
      answerPatches('Reverted');
      history(resultOf(type, { beta: 'Reverted' }));

      expect(ids()).toEqual(['alpha', 'beta', 'gamma', 'delta']);
      expect([cards()[0], cards()[2], cards()[3]]).toEqual(before);
      expect(cards()[1].suggestion.startOffset).toBe(6);

      panel.refreshHistory();
      history(resultOf(type, { beta: 'Reverted' }));
      expect(ids()).withContext('a second read adds nothing').toEqual(['alpha', 'beta', 'gamma', 'delta']);
    });

    it(`${type}: a dismissed card stays away while its outcome is still being stored, also when it was the last`, () => {
      open(type, resultOf(type, { gamma: 'Accepted', delta: 'Accepted' }));
      press('dismiss', 'alpha');
      panel.refreshHistory();
      history(resultOf(type, { gamma: 'Accepted', delta: 'Accepted' }));
      expect(ids()).toEqual(['beta']);
      press('dismiss', 'beta');
      panel.refreshHistory();
      history(resultOf(type, { gamma: 'Accepted', delta: 'Accepted' }));
      expect(ids()).toEqual([]);
    });
  }

  /** The host answers a correction: the document holds `text` now. */
  function hostApplies(text: (now: string) => string): void {
    panel.applyCorrection.subscribe(e => {
      const next = text(panel.documentText);
      e.applied?.(next);
      show({ documentText: next });
    });
  }

  function failPatch(id: string): void {
    patches.find(p => p.id === id)!.answer.error(new Error('refused'));
  }

  for (const type of ['Proofread', 'LineEdit', 'LinguisticAnalysis']) {
    it(`${type}: a dismissed card returns with a full read once storing its outcome has failed, not before`, () => {
      open(type, resultOf(type));
      press('dismiss', 'beta');
      panel.refreshHistory();
      history(resultOf(type));
      expect(ids()).toEqual(['alpha', 'gamma', 'delta']);
      failPatch('beta');
      panel.refreshHistory();
      history(resultOf(type));
      expect(ids()).toEqual(WORDS);
    });
  }

  for (const type of ['Proofread', 'LineEdit']) {
    it(`${type}: an accepted card stays away also when storing its outcome has failed`, () => {
      open(type, resultOf(type));
      hostApplies(now => now.replace('beta', 'betaX'));
      press('accept', 'beta');
      failPatch('beta');
      panel.refreshHistory();
      history(resultOf(type));
      expect(ids()).toEqual(['alpha', 'gamma', 'delta']);
    });

    it(`${type}: accepted and set aside in this session stay away until the accepted one is reverted`, () => {
      open(type, resultOf(type));
      panel.applyCorrection.subscribe(e => {
        const text = TEXT.replace('beta', 'betaX').replace('delta', 'other');
        e.applied!(text);
        show({ documentText: text });
      });
      press('accept', 'beta');
      expect(patches.map(p => `${p.id}:${p.outcome}`).sort()).toEqual(['beta:Accepted', 'delta:Outdated']);

      panel.refreshHistory();
      history(resultOf(type));
      expect(ids()).toEqual(['alpha', 'gamma']);

      show({ documentText: TEXT });
      panel.markSuggestionReverted(`r-${type}`, 'beta', 'betaX', 'beta');
      answerPatches('Reverted');
      history(resultOf(type, { beta: 'Reverted' }));
      expect(ids()).toEqual(['alpha', 'beta', 'gamma']);
    });

    it(`${type}: a reverted suggestion returns also through a read that keeps this session's outcomes`, () => {
      open(type, resultOf(type));
      press('accept', 'beta');
      panel.markSuggestionReverted(`r-${type}`, 'beta', 'betaX', 'beta');
      answerPatches('Reverted');
      panel.onKtivModeChanged();
      history(resultOf(type, { beta: 'Reverted' }));
      expect(ids()).toEqual(WORDS);
    });
  }

  it('a revert of another suggestion, asked for on the Versions tab, does not bring an accepted card back', () => {
    open('Proofread', resultOf('Proofread', { gamma: 'Accepted' }));
    press('accept', 'beta');
    panel.selectSubTab('versions');
    panel.markSuggestionReverted('r-Proofread', 'gamma', 'gammaX', 'gamma');
    answerPatches('Reverted');
    history(resultOf('Proofread', { gamma: 'Reverted' }));
    panel.selectSubTab('run');
    fixture.detectChanges();
    expect(ids()).toEqual(['alpha', 'gamma', 'delta']);
  });

  it('a reverted suggestion that is applied again stays away while that is still being stored', () => {
    open('Proofread', resultOf('Proofread', { beta: 'Reverted' }));
    panel.onRedoVersion({
      analysisResultId: 'r-Proofread', suggestionId: 'beta', originalText: 'beta', suggestedText: 'betaX',
    } as Parameters<AnalysisPanelComponent['onRedoVersion']>[0]);
    panel.selectSubTab('history');
    history(resultOf('Proofread', { beta: 'Reverted' }));
    panel.selectSubTab('run');
    fixture.detectChanges();
    expect(ids()).toEqual(['alpha', 'gamma', 'delta']);
  });

  it('a redo the editor skipped stores nothing and leaves the reverted card open; an applied one is stored once', () => {
    open('Proofread', resultOf('Proofread', { beta: 'Reverted' }));
    const version = {
      analysisResultId: 'r-Proofread', suggestionId: 'beta', originalText: 'beta', suggestedText: 'betaX',
    } as Parameters<AnalysisPanelComponent['onRedoVersion']>[0];
    const corrections: ApplyCorrectionEvent[] = [];
    panel.applyCorrection.subscribe(e => corrections.push(e));

    panel.onRedoVersion(version);
    corrections[0].notApplied!();
    panel.refreshHistory();
    history(resultOf('Proofread', { beta: 'Reverted' }));
    expect(patches).toEqual([]);
    expect(ids()).toEqual(WORDS);

    panel.onRedoVersion(version);
    corrections[1].applied!(TEXT.replace('beta', 'betaX'));
    corrections[1].applied!(TEXT.replace('beta', 'betaX'));
    expect(patches.map(p => `${p.id}:${p.outcome}`)).toEqual(['beta:Accepted']);
  });

  it('a late failure of an older dismissal does not release a newer one that is still being stored', () => {
    open('Proofread', resultOf('Proofread'));
    press('dismiss', 'beta');
    show({ chapterId: 'c2', documentChapterId: 'c2' });
    show({ chapterId: 'c', documentChapterId: 'c' });
    history(resultOf('Proofread'));
    press('dismiss', 'beta');
    const [older, newer] = patches;

    older.answer.error(new Error('refused'));
    panel.refreshHistory();
    history(resultOf('Proofread'));
    expect(ids()).toEqual(['alpha', 'gamma', 'delta']);

    newer.answer.error(new Error('refused'));
    panel.refreshHistory();
    history(resultOf('Proofread'));
    expect(ids()).toEqual(WORDS);
  });

  it('another chapter starts with no card held back', () => {
    open('Proofread', resultOf('Proofread'));
    press('dismiss', 'beta');
    show({ chapterId: 'c2', documentChapterId: 'c2' });
    show({ chapterId: 'c', documentChapterId: 'c' });
    history(resultOf('Proofread'));
    expect(ids()).toEqual(WORDS);
  });

  describe('the run time', () => {
    const runTime = () => (fixture.nativeElement as HTMLElement).querySelector('.run-duration');

    function run(...before: AnalysisResultDto[]): void {
      open('Proofread', ...before);
      panel.runAnalysis();
      runs[0].next(resultOf('Proofread', {}, 'new', 3));
      runs[0].complete();
      fixture.detectChanges();
      expect(runTime()).not.toBeNull();
    }

    it('stays when the same result is read again', () => {
      run();
      panel.onKtivModeChanged();
      history(resultOf('Proofread', {}, 'new', 3));
      expect(runTime()).not.toBeNull();
    });

    it('is gone after a chapter switch, and on the way back', () => {
      run();
      show({ chapterId: 'c2', documentChapterId: 'c2' });
      history(resultOf('Proofread', {}, 'other', 2));
      expect(cards().length).toBeGreaterThan(0);
      expect(runTime()).toBeNull();
      show({ chapterId: 'c', documentChapterId: 'c' });
      history(resultOf('Proofread', {}, 'new', 3));
      expect(runTime()).toBeNull();
    });

    it('is not shown beside the result of another type', () => {
      run(resultOf('LineEdit'));
      panel.onSelectAnalysisType('LineEdit');
      fixture.detectChanges();
      expect(cards().length).toBeGreaterThan(0);
      expect(runTime()).toBeNull();
      history(resultOf('Proofread', {}, 'new', 3), resultOf('LineEdit'));
      expect(runTime()).toBeNull();
    });

    function stream(...before: AnalysisResultDto[]): void {
      open('LinguisticAnalysis', ...before);
      panel.runStreaming();
      streams[0].next('{}');
      streams[0].complete();
      fixture.detectChanges();
      expect(panel.latestResult!.id).toBeFalsy();
      expect(runTime()).not.toBeNull();
    }

    it('stays when the stored row takes the place of the streamed result', () => {
      stream(resultOf('LinguisticAnalysis'));
      history(resultOf('LinguisticAnalysis', {}, 'new', 3), resultOf('LinguisticAnalysis'));
      expect(panel.latestResult!.id).toBe('new');
      expect(runTime()).not.toBeNull();
    });

    it('is gone when a result of another type takes the place of the streamed one', () => {
      stream(resultOf('LineEdit', {}, 'edit'));
      panel.onSelectAnalysisType('LineEdit');
      fixture.detectChanges();
      expect(panel.latestResult!.id).toBe('edit');
      expect(runTime()).toBeNull();
    });
  });
});
