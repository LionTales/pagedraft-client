/**
 * A suggestion whose text the author edited away before judging it: stored as `Outdated`, and shown exactly as a
 * dismissed one. Driven through the real panel, tabs, anchor service and AnalysisService, against a small server
 * that keeps the outcomes it is sent, so a reload reads back what the client stored.
 */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { EMPTY, NEVER, of } from 'rxjs';

import { AnalysisPanelComponent } from './analysis-panel.component';
import { AnalysisHistoryTabComponent } from './analysis-history-tab.component';
import { AnalysisResultDto, AnalysisSuggestionDto, isSetAsideOutcome } from '../../core/models/analysis';
import { AiTierService } from '../../core/services/ai-tier.service';
import { AnalysisRunOrchestrationService } from '../../core/services/analysis-run-orchestration.service';
import { FeedbackService } from '../../core/services/feedback.service';
import { HebrewStyleService } from '../../core/services/hebrew-style.service';
import { JobRegistryService } from '../../core/services/job-registry.service';

const TEXT = 'alpha beta gamma delta';
const EDITED = 'alpha brand new gamma delta';

describe('isSetAsideOutcome', () => {
  it('covers the three outcomes that leave a suggestion off the table unapplied, in any case', () => {
    for (const o of ['Dismissed', 'Superseded', 'Outdated', 'outdated']) expect(isSetAsideOutcome(o)).withContext(o).toBeTrue();
    for (const o of ['Accepted', 'Reverted', 'Pending', '', null, undefined]) expect(isSetAsideOutcome(o)).withContext(String(o)).toBeFalse();
  });
});

describe('A suggestion the author edited away', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<AnalysisPanelComponent>;
  /** The stored rows. */
  let stored: AnalysisSuggestionDto[];
  let analysisType: string;
  /** Every outcome write, in order. */
  let writes: string[];

  beforeEach(() => {
    analysisType = 'Proofread';
    writes = [];
    TestBed.configureTestingModule({
      imports: [AnalysisPanelComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: FeedbackService, useValue: {} },
        { provide: AiTierService, useValue: { watch: () => NEVER, get: () => NEVER, refresh: () => NEVER } },
        { provide: HebrewStyleService, useValue: { watch: () => NEVER, readState: () => NEVER, landed$: NEVER } },
        { provide: JobRegistryService, useValue: { jobs$: of([]), jobById$: () => of(null), track: () => undefined } },
        {
          provide: AnalysisRunOrchestrationService,
          useValue: { activeRun$: of(null), activeRun: null, startRun: () => EMPTY, takeUnheardRunTerminal: () => null, formatRunDuration: () => null },
        },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  function seed(categories: [string, string] = ['word', 'word']): void {
    const row = (id: string, original: string, category: string, orderIndex: number): AnalysisSuggestionDto => ({
      id, analysisResultId: 'r-1', originalText: original, suggestedText: `${original}-new`, category, orderIndex,
      startOffset: TEXT.indexOf(original), endOffset: TEXT.indexOf(original) + original.length, outcome: null,
    });
    stored = [row('s-beta', 'beta', categories[0], 0), row('s-delta', 'delta', categories[1], 1)];
  }

  function result(): AnalysisResultDto {
    return {
      id: 'r-1', chapterId: 'chap-1', bookId: 'book-1', sceneId: null, jobId: null, type: analysisType, analysisType,
      scope: 'Chapter', status: 'Active', language: 'en', structuredResult: null,
      resultText: analysisType === 'LineEdit' ? '{"suggestions":[]}' : TEXT,
      createdAt: '2026-01-01T00:00:00Z', proofreadNoChangesHint: false,
      suggestions: stored.map(s => ({ ...s })),
    };
  }

  /** Answer everything the panel asked for; an outcome PATCH changes the stored row. */
  function serve(): void {
    for (let round = 0; round < 5; round++) {
      const requests = http.match(() => true).filter(r => !r.cancelled);
      if (!requests.length) return;
      for (const r of requests) {
        const url = r.request.url;
        if (r.request.method === 'PATCH') {
          const id = url.split('/').at(-2)!;
          const outcome = (r.request.body as { outcome: string }).outcome;
          writes.push(`${id}:${outcome}`);
          stored.find(s => s.id === id)!.outcome = outcome;
          r.flush(null);
        } else if (url.endsWith('/analyses')) {
          r.flush([result()]);
        } else if (url.endsWith('/versions')) {
          r.flush([]);
        } else {
          r.flush({});
        }
      }
      fixture.detectChanges();
    }
  }

  /** Mount a fresh panel over the stored rows, as a page load does. */
  function open(documentText: string): void {
    fixture?.destroy();
    fixture = TestBed.createComponent(AnalysisPanelComponent);
    fixture.componentInstance.selectedAnalysisType = analysisType;
    const inputs = { bookId: 'book-1', chapterId: 'chap-1', bookLanguage: 'en', documentChapterId: 'chap-1', documentText };
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    serve();
  }

  function type(documentText: string): void {
    fixture.componentRef.setInput('documentText', documentText);
    fixture.detectChanges();
    fixture.componentInstance.onHighlightOptionChange();
    fixture.detectChanges();
    serve();
  }

  function tab(name: 'run' | 'history'): void {
    fixture.componentInstance.selectSubTab(name);
    fixture.detectChanges();
    serve();
  }

  /** The originals on the cards of the tab that is open. */
  function cards(): string[] {
    return fixture.debugElement
      .queryAll(By.css('app-suggestion-card'))
      .map(d => (d.componentInstance as { suggestion: { original: string } }).suggestion.original);
  }

  function historyCards(filter: 'all' | 'dismissed' | 'pending'): string[] {
    const history = fixture.debugElement.query(By.directive(AnalysisHistoryTabComponent)).componentInstance as AnalysisHistoryTabComponent;
    history.historySuggestionStatusFilter = filter;
    fixture.detectChanges();
    return cards();
  }

  for (const [kind, category] of [['Proofread', 'word'], ['LineEdit', 'clarity']] as const) {
    it(`${kind}: is stored as Outdated and leaves the list, before and after a reload`, () => {
      analysisType = kind;
      seed([category, category]);
      open(TEXT);
      expect(cards()).toEqual(['beta', 'delta']);

      type(EDITED);

      expect(writes).toEqual(['s-beta:Outdated']);
      expect(cards()).toEqual(['delta']);

      open(EDITED);
      expect(cards()).toEqual(['delta']);
      expect(writes.length).withContext('a reload writes nothing').toBe(1);

      tab('history');
      expect(historyCards('dismissed')).toEqual(['beta']);
      expect(fixture.nativeElement.querySelector('.status-badge.dismissed')?.textContent).toContain('Dismissed');
      expect(historyCards('pending')).toEqual(['delta']);
      expect(historyCards('all').length).toBe(2);
    });
  }

  it('does not come back when the author undoes the edit, in the session or after a reload', () => {
    seed();
    open(TEXT);
    type(EDITED);
    type(TEXT);
    expect(cards()).toEqual(['delta']);
    open(TEXT);
    expect(cards()).toEqual(['delta']);
    expect(writes).toEqual(['s-beta:Outdated']);
  });

  it('a click on Dismiss still stores Dismissed, also on a suggestion that was reverted', () => {
    seed();
    stored[1].outcome = 'Reverted';
    open(TEXT);
    const dismiss = () => (fixture.nativeElement.querySelector('.btn-dismiss') as HTMLButtonElement).click();

    dismiss();
    fixture.detectChanges();
    serve();
    dismiss();
    fixture.detectChanges();
    serve();

    expect(writes).toEqual(['s-beta:Dismissed', 's-delta:Dismissed']);
  });

  it('never overwrites a dismissal made in the History tab, whose card the Run list still holds', () => {
    seed();
    open(TEXT);
    tab('history');
    historyCards('pending');
    (fixture.nativeElement.querySelector('.btn-dismiss') as HTMLButtonElement).click();
    fixture.detectChanges();
    serve();
    tab('run');

    type('alpha gamma');

    expect(writes).toEqual(['s-beta:Dismissed', 's-delta:Outdated']);
    expect(cards()).toEqual([]);
  });

  it('leaves a consistency note on the list, dimmed and with no outcome, and hides one stored as Outdated', () => {
    analysisType = 'LinguisticAnalysis';
    seed(['consistency-tense', 'consistency-tense']);
    stored[1].outcome = 'Outdated';
    open(TEXT);
    expect(cards()).toEqual(['beta']);

    type(EDITED);

    expect(writes).toEqual([]);
    expect(cards()).toEqual(['beta']);
    tab('history');
    expect(historyCards('dismissed')).toEqual(['delta']);
  });
});
