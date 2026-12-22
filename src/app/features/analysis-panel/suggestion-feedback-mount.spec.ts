/**
 * The feedback widget on the suggestion cards, driven through the real card, the real widget and the real
 * FeedbackService: which cards take a vote, what the vote carries, and what the two tabs that list cards do
 * with a note in progress when their list is rebuilt.
 */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { NEVER } from 'rxjs';

import { AnalysisHistoryTabComponent } from './analysis-history-tab.component';
import { AnalysisRunTabComponent } from './analysis-run-tab.component';
import { SuggestionCardComponent } from './suggestion-card.component';
import { AnalysisResultDto, AnalysisSuggestion, AnalysisSuggestionDto } from '../../core/models/analysis';
import { FEEDBACK_STRINGS_EN, FEEDBACK_STRINGS_HE } from '../../core/i18n/feedback-strings';
import { AiTierService } from '../../core/services/ai-tier.service';
import { HebrewStyleService } from '../../core/services/hebrew-style.service';
import { FeedbackWidgetComponent } from '../../shared/feedback-widget/feedback-widget.component';

function proofread(over: Partial<AnalysisSuggestion> = {}): AnalysisSuggestion {
  return { id: 'sg-1', original: 'original words', suggested: 'suggested words', category: 'word', ...over };
}

describe('The feedback widget on suggestion cards', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [SuggestionCardComponent, AnalysisRunTabComponent, AnalysisHistoryTabComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: AiTierService, useValue: { watch: () => NEVER, readState: () => NEVER, tierChanged$: NEVER } },
        { provide: HebrewStyleService, useValue: { watch: () => NEVER, readState: () => NEVER, landed$: NEVER } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  // Also the proof that mounting a card sends nothing.
  afterEach(() => http.verify());

  function thumbs(fixture: ComponentFixture<unknown>): HTMLElement[] {
    return fixture.debugElement.queryAll(By.css('[data-testid="fw-down"]')).map(d => d.nativeElement);
  }

  describe('the card', () => {
    let fixture: ComponentFixture<SuggestionCardComponent>;

    function render(suggestion: AnalysisSuggestion, inputs: Partial<SuggestionCardComponent> = {}): void {
      fixture = TestBed.createComponent(SuggestionCardComponent);
      fixture.componentRef.setInput('suggestion', suggestion);
      for (const [name, value] of Object.entries({ proofread: true, ...inputs })) {
        fixture.componentRef.setInput(name, value);
      }
      fixture.detectChanges();
    }

    function voteBody(): Record<string, unknown> & { context: Record<string, unknown> } {
      thumbs(fixture)[0].click();
      fixture.detectChanges();
      return http.expectOne(r => r.method === 'POST' && r.url === '/api/feedback').request.body;
    }

    it('votes on the suggestion, with its class and rule and none of its text', () => {
      render(proofread({ category: 'ktiv-male', ruleId: 'ktiv-male', reason: 'reason words', contextBefore: 'before words' }));

      const body = voteBody();

      expect(body['area']).toBe('suggestion-card');
      expect(body['targetType']).toBe('analysis-suggestion');
      expect(body['targetId']).toBe('sg-1');
      expect(body.context['editClass']).toBe('ktiv-male');
      expect(body.context['ruleId']).toBe('ktiv-male');
      expect(JSON.stringify(body)).not.toMatch(/words/);
    });

    it('sends no class for a Proofread category outside the vocabulary', () => {
      render(proofread({ category: 'some words' }));
      const body = voteBody();
      expect('editClass' in body.context).toBeFalse();
      expect(JSON.stringify(body)).not.toMatch(/words/);
    });

    it('sends no class for a line edit, even when its category spells one', () => {
      for (const category of ['word', 'clarity', 'rhythm words']) {
        render(proofread({ category, ruleId: null }), { proofread: false });
        const body = voteBody();
        expect(body['targetId']).toBe('sg-1');
        expect('editClass' in body.context).withContext(category).toBeFalse();
        expect('ruleId' in body.context).withContext(category).toBeFalse();
      }
    });

    it('sends the note with the same target and codes as the vote', () => {
      render(proofread());
      thumbs(fixture)[0].click();
      fixture.detectChanges();
      http.expectOne(r => r.method === 'POST').flush({ id: 'fb-1', verdict: 'down', text: null });
      fixture.detectChanges();
      const input = fixture.debugElement.query(By.css('.fw-note-input')).nativeElement as HTMLTextAreaElement;
      input.value = 'a note';
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();

      fixture.debugElement.query(By.css('[data-testid="fw-note-save"]')).nativeElement.click();

      const body = http.expectOne(r => r.method === 'POST').request.body;
      expect(body.text).toBe('a note');
      expect(body.targetId).toBe('sg-1');
      expect(body.context.editClass).toBe('word');
    });

    it('renders no widget DOM for a suggestion with no stored id', () => {
      render(proofread({ id: undefined }));
      expect(thumbs(fixture).length).toBe(0);
      expect(fixture.nativeElement.querySelector('.fw')).toBeNull();
      expect(fixture.nativeElement.querySelector('.btn-accept')).not.toBeNull();
    });

    it('mounts no widget on a consistency card, with or without a suggested text', () => {
      for (const suggested of ['', 'suggested words']) {
        render(proofread({ category: 'consistency-pov', suggested }), { proofread: false });
        expect(fixture.debugElement.query(By.directive(FeedbackWidgetComponent))).withContext(suggested).toBeNull();
      }
      // A line edit's own `consistency` category is not a consistency card.
      render(proofread({ category: 'consistency' }), { proofread: false });
      expect(thumbs(fixture).length).toBe(1);
    });

    it('names the suggestion, not an answer, in both languages', () => {
      for (const [lang, strings] of [['he', FEEDBACK_STRINGS_HE], ['en', FEEDBACK_STRINGS_EN]] as const) {
        render(proofread(), { lang });
        const widget = fixture.debugElement.query(By.directive(FeedbackWidgetComponent)).nativeElement as HTMLElement;
        expect(widget.getAttribute('dir')).toBe(lang === 'he' ? 'rtl' : 'ltr');
        expect(thumbs(fixture)[0].getAttribute('aria-label')).toBe(strings['voteDownAriaSuggestion']);
        thumbs(fixture)[0].click();
        fixture.detectChanges();
        http.expectOne(r => r.method === 'POST');
        expect(widget.querySelector('.fw-note-title')?.textContent).toBe(strings['noteTitleSuggestion']);
      }
    });

    it('names each card\'s thumbs by its own text, in both languages, and sends none of it', () => {
      const long = 'a'.repeat(60);
      for (const [lang, strings] of [['he', FEEDBACK_STRINGS_HE], ['en', FEEDBACK_STRINGS_EN]] as const) {
        const name = () => fixture.nativeElement.querySelector('.fw-thumbs').getAttribute('aria-label') as string;
        render(proofread(), { lang });
        expect(name()).toBe(`${strings['voteGroupAriaSuggestion']}: original words`);
        expect(JSON.stringify(voteBody())).not.toMatch(/words/);

        render(proofread({ original: long }), { lang });
        expect(name()).toBe(`${strings['voteGroupAriaSuggestion']}: ${'a'.repeat(40)}...`);
      }
    });

    it('keeps a click inside the widget from jumping to the text', () => {
      render(proofread({ startOffset: 1, endOffset: 5 }));
      const jumps: AnalysisSuggestion[] = [];
      fixture.componentInstance.showInDocument.subscribe(s => jumps.push(s));
      thumbs(fixture)[0].click();
      fixture.detectChanges();
      http.expectOne(r => r.method === 'POST');

      fixture.nativeElement.querySelector('.fw-note-input').click();
      fixture.nativeElement.querySelector('.fw-note-title').click();
      expect(jumps.length).toBe(0);

      // The card's own body still jumps.
      fixture.nativeElement.querySelector('.suggestion-fields').click();
      expect(jumps.length).toBe(1);
    });
  });

  /** Vote down, which opens the note, and type a draft that is never saved. */
  function startNote(fixture: ComponentFixture<unknown>, index: number): void {
    thumbs(fixture)[index].click();
    fixture.detectChanges();
    http.expectOne(r => r.method === 'POST').flush({ id: 'fb-1', verdict: 'down', text: null });
    fixture.detectChanges();
    const input = fixture.debugElement.query(By.css('.fw-note-input')).nativeElement as HTMLTextAreaElement;
    input.value = 'half a note';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  function draft(fixture: ComponentFixture<unknown>): string | undefined {
    return fixture.debugElement
      .queryAll(By.directive(FeedbackWidgetComponent))
      .map(d => d.componentInstance as FeedbackWidgetComponent)
      .find(w => w.targetId === 'sg-2')?.noteDraft;
  }

  describe('the Run tab', () => {
    let fixture: ComponentFixture<AnalysisRunTabComponent>;

    beforeEach(() => {
      fixture = TestBed.createComponent(AnalysisRunTabComponent);
    });

    it('gives every Proofread card the widget and keeps a draft when the list is rebuilt', () => {
      fixture.componentRef.setInput('proofreadSuggestions', [proofread(), proofread({ id: 'sg-2' })]);
      fixture.detectChanges();
      expect(thumbs(fixture).length).toBe(2);
      startNote(fixture, 1);

      // The first card was dismissed and an explanation replaced the second card's object.
      fixture.componentRef.setInput('proofreadSuggestions', [proofread({ id: 'sg-2', explanation: 'why' })]);
      fixture.detectChanges();

      expect(thumbs(fixture).length).toBe(1);
      expect(draft(fixture)).toBe('half a note');
    });

    it('gives LineEdit cards the widget and consistency cards none', () => {
      const result = (analysisType: string) =>
        ({ id: 'r-1', type: analysisType, analysisType, language: 'he' }) as AnalysisResultDto;
      fixture.componentRef.setInput('selectedAnalysisType', 'LineEdit');
      fixture.componentRef.setInput('latestResult', result('LineEdit'));
      fixture.componentRef.setInput('lineEditRunSuggestions', [proofread({ category: 'clarity' }), proofread({ id: 'sg-2', category: 'flow' })]);
      fixture.detectChanges();
      expect(thumbs(fixture).length).toBe(2);
      startNote(fixture, 1);
      fixture.componentRef.setInput('lineEditRunSuggestions', [proofread({ id: 'sg-2', category: 'flow' })]);
      fixture.detectChanges();
      expect(draft(fixture)).toBe('half a note');

      fixture.componentRef.setInput('selectedAnalysisType', 'LinguisticAnalysis');
      fixture.componentRef.setInput('latestResult', result('LinguisticAnalysis'));
      fixture.componentRef.setInput('lineEditRunSuggestions', []);
      fixture.componentRef.setInput('consistencyRunSuggestions', [proofread({ category: 'consistency-tense', suggested: '' })]);
      fixture.detectChanges();
      expect(fixture.debugElement.queryAll(By.css('app-suggestion-card')).length).toBe(1);
      expect(thumbs(fixture).length).toBe(0);
    });
  });

  describe('the History tab', () => {
    function row(id: string, category: string, outcome: string | null): AnalysisSuggestionDto {
      return {
        id, analysisResultId: 'r-1', originalText: 'original words', suggestedText: 'suggested words',
        startOffset: 0, endOffset: 5, category, outcome, orderIndex: 0,
      };
    }

    function history(analysisType: string, category: string): AnalysisResultDto[] {
      return [{
        id: 'r-1', chapterId: 'ch-1', type: analysisType, analysisType, resultText: '', language: 'he',
        createdAt: new Date().toISOString(), suggestions: [row('sg-1', category, 'Accepted'), row('sg-2', category, null)],
      } as unknown as AnalysisResultDto];
    }

    function render(analysisType: string, category: string): ComponentFixture<AnalysisHistoryTabComponent> {
      const fixture = TestBed.createComponent(AnalysisHistoryTabComponent);
      fixture.componentRef.setInput('history', history(analysisType, category));
      fixture.detectChanges();
      return fixture;
    }

    for (const [analysisType, category] of [['Proofread', 'word'], ['LineEdit', 'clarity']] as const) {
      it(`gives decided and pending ${analysisType} cards the widget and keeps a draft when the list is rebuilt`, () => {
        const fixture = render(analysisType, category);
        expect(thumbs(fixture).length).toBe(2);
        const second = fixture.debugElement
          .queryAll(By.directive(FeedbackWidgetComponent))
          .findIndex(d => (d.componentInstance as FeedbackWidgetComponent).targetId === 'sg-2');
        startNote(fixture, second);

        fixture.componentRef.setInput('history', history(analysisType, category));
        fixture.detectChanges();

        expect(thumbs(fixture).length).toBe(2);
        expect(draft(fixture)).toBe('half a note');
      });
    }

    it('gives consistency cards none', () => {
      const fixture = render('LinguisticAnalysis', 'consistency-pov');
      expect(fixture.debugElement.queryAll(By.css('app-suggestion-card')).length).toBe(2);
      expect(thumbs(fixture).length).toBe(0);
    });
  });
});
