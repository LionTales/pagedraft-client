import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { NEVER, of, throwError } from 'rxjs';

import { AnalysisPanelComponent } from './analysis-panel.component';
import { SuggestionCardComponent } from './suggestion-card.component';
import { AnalysisResultDto, AnalysisSuggestion } from '../../core/models/analysis';
import { AnalysisService } from '../../core/services/analysis.service';
import { DocumentVersionService } from '../../core/services/document-version.service';
import { HebrewStyleService } from '../../core/services/hebrew-style.service';
import { JobRegistryService } from '../../core/services/job-registry.service';
import { StyleBaselineService } from '../../core/services/style-baseline.service';
import { FeedbackWidgetComponent } from '../../shared/feedback-widget/feedback-widget.component';
import { ApplyCorrectionEvent } from '../language-engine/issue-panel.component';

/** `gamma` occurs twice, so only its position tells the two apart. */
const TEXT = 'alpha beta gamma delta gamma omega';
type Row = [id: string, original: string, start: number, suggested?: string];
const ALPHA: Row = ['alpha', 'alpha', 0];
const BETA: Row = ['beta', 'beta', 6, 'better'];
const SECOND_GAMMA: Row = ['gamma-2', 'gamma', 23];
const OMEGA: Row = ['omega', 'omega', 29];

for (const type of ['Proofread', 'LineEdit']) {
  describe(`Accepting one ${type} card`, () => {
    let fixture: ComponentFixture<AnalysisPanelComponent>;
    let http: HttpTestingController;
    let rows: Row[];
    let writes: string[];
    let patchFails: boolean;
    let corrections: ApplyCorrectionEvent[];
    /** What the editor is told to highlight, in order, as the words each range covers in the text of that moment. */
    let highlighted: string[][];
    let documentText: string;
    /** How the host answers a correction: applies it, or leaves the text alone and says so now or later. */
    let editor: 'applies' | 'skips' | 'fails-later';
    /** What the author typed since the panel last got the text; it lands together with the correction. */
    let typed: string;

    beforeEach(() => {
      rows = [ALPHA, BETA, SECOND_GAMMA, OMEGA];
      writes = [];
      patchFails = false;
      corrections = [];
      highlighted = [];
      documentText = TEXT;
      editor = 'applies';
      typed = '';
      TestBed.configureTestingModule({
        imports: [AnalysisPanelComponent],
        providers: [
          provideHttpClient(),
          provideHttpClientTesting(),
          provideRouter([]),
          {
            provide: AnalysisService,
            useValue: {
              getChunkThresholds: () => NEVER,
              getHistory: (_book: string, chapterId: string) => of([result(chapterId)]),
              updateSuggestionOutcome: (_b: string, _c: string, id: string, outcome: string) => {
                writes.push(`${id}:${outcome}`);
                return patchFails ? throwError(() => new Error('refused')) : of(undefined);
              },
            },
          },
          { provide: DocumentVersionService, useValue: { list: () => of([]) } },
          { provide: StyleBaselineService, useValue: { getStyleBaselineStatus: () => NEVER } },
          { provide: JobRegistryService, useValue: { track: () => undefined, jobById$: () => of(null), jobs$: of([]) } },
          { provide: HebrewStyleService, useValue: { watch: () => NEVER, readState: () => NEVER, landed$: NEVER } },
        ],
      });
      http = TestBed.inject(HttpTestingController);
    });

    function result(chapterId: string): AnalysisResultDto {
      return {
        id: `r-${chapterId}`, chapterId, type, analysisType: type, status: 'Active', language: 'en',
        createdAt: '2026-01-01T00:00:00Z', resultText: type === 'LineEdit' ? '{"suggestions":[]}' : TEXT,
        suggestions: rows.map(([id, originalText, startOffset, suggestedText], orderIndex) => ({
          id, analysisResultId: `r-${chapterId}`, originalText, suggestedText: suggestedText ?? `${originalText}X`,
          startOffset, endOffset: startOffset + originalText.length, category: 'word', orderIndex, outcome: null,
        })),
      } as unknown as AnalysisResultDto;
    }

    function open(): void {
      fixture = TestBed.createComponent(AnalysisPanelComponent);
      const panel = fixture.componentInstance;
      panel.selectedAnalysisType = type;
      panel.suggestionRangesChange.subscribe(ranges =>
        highlighted.push(ranges.map(r => documentText.slice(r.startOffset, r.endOffset))));
      panel.applyCorrection.subscribe(event => {
        corrections.push(event);
        if (editor === 'skips') {
          event.notApplied?.();
          return;
        }
        setTimeout(() => {
          if (editor === 'fails-later') event.notApplied?.();
          else {
            documentText = documentText.slice(0, event.startOffset) + event.text + documentText.slice(event.endOffset) + typed;
            event.applied?.(documentText);
            show(documentText);
          }
        });
      });
      const inputs = { bookId: 'b', chapterId: 'c', bookLanguage: 'en', documentChapterId: 'c', documentText };
      for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
      fixture.detectChanges();
      highlighted = [];
    }

    function show(text: string): void {
      documentText = text;
      fixture.componentRef.setInput('documentText', text);
      fixture.detectChanges();
    }

    function cards(): SuggestionCardComponent[] {
      return fixture.debugElement.queryAll(By.directive(SuggestionCardComponent)).map(d => d.componentInstance);
    }

    const ids = () => cards().map(c => c.suggestion.id);
    const wordAt = (s: AnalysisSuggestion) => documentText.slice(s.startOffset!, s.endOffset!);

    function press(button: 'accept' | 'dismiss', id: string): void {
      const card = fixture.debugElement.queryAll(By.directive(SuggestionCardComponent))
        .find(d => (d.componentInstance as SuggestionCardComponent).suggestion.id === id)!;
      (card.nativeElement.querySelector(`.btn-${button}`) as HTMLButtonElement).click();
      fixture.detectChanges();
    }

    function widget(id: string): FeedbackWidgetComponent {
      return fixture.debugElement.queryAll(By.directive(FeedbackWidgetComponent))
        .map(d => d.componentInstance as FeedbackWidgetComponent).find(w => w.targetId === id)!;
    }

    function voteDownAndStartNote(id: string): void {
      widget(id).vote('down');
      http.expectOne(r => r.method === 'POST' && r.url === '/api/feedback').flush({ id: 'fb', verdict: 'down', text: null });
      widget(id).noteDraft = 'half a note';
      fixture.detectChanges();
    }

    function expectVoteAndDraftKept(id: string): void {
      expect(widget(id).noteDraft).toBe('half a note');
      expect(widget(id).verdict).toBe('down');
    }

    it('keeps the other cards, a vote and a note on them, and moves their ranges to the corrected text', fakeAsync(() => {
      open();
      voteDownAndStartNote('gamma-2');
      const kept = cards().filter(c => c.suggestion.id !== 'beta');

      press('accept', 'beta');

      expect(ids()).withContext('before the text arrives').toEqual(['alpha', 'gamma-2', 'omega']);
      expectVoteAndDraftKept('gamma-2');
      expect(highlighted.flat()).withContext('no range is shown before the text arrives').toEqual([]);

      tick();

      expect(documentText).toBe('alpha better gamma delta gamma omega');
      expect(cards()).withContext('the same card instances').toEqual(kept);
      expectVoteAndDraftKept('gamma-2');
      expect(cards().map(c => [c.suggestion.startOffset, wordAt(c.suggestion), c.stale]))
        .toEqual([[0, 'alpha', false], [25, 'gamma', false], [31, 'omega', false]]);
      expect(highlighted.at(-1)).toEqual(['alpha', 'gamma', 'omega']);
      expect(writes).toEqual(['beta:Accepted']);
    }));

    it('moves the ranges, and sets aside a card the accept broke, also while highlights are switched off', fakeAsync(() => {
      rows = [ALPHA, BETA, ['overlap', 'beta gamma', 6], SECOND_GAMMA, OMEGA];
      open();
      fixture.componentInstance.highlightSuggestionsInDocument = false;
      press('accept', 'beta');
      tick();
      expect(cards().map(c => wordAt(c.suggestion))).toEqual(['alpha', 'gamma', 'omega']);
      expect(highlighted.flat()).toEqual([]);
    }));

    it('ignores a second accept until the text arrives, and shows no range for a dismiss made meanwhile', fakeAsync(() => {
      open();
      press('accept', 'beta');
      press('accept', 'omega');
      press('dismiss', 'alpha');

      expect(corrections.length).toBe(1);
      expect(ids()).toEqual(['gamma-2', 'omega']);
      expect(highlighted.flat()).toEqual([]);

      tick();
      press('accept', 'omega');
      tick();

      expect(documentText).toBe('alpha better gamma delta gamma omegaX');
      expect(writes).toEqual(['alpha:Dismissed', 'beta:Accepted', 'omega:Accepted']);
      expect(highlighted.at(-1)).toEqual(['gamma']);
    }));

    it('leaves a card before the edit where it is when the new words repeat the text before them', fakeAsync(() => {
      documentText = 'cat dog cat';
      rows = [['cat-1', 'cat', 0], ['dog', 'dog', 4, 'cat dog'], ['cat-2', 'cat', 8]];
      open();
      press('accept', 'dog');
      tick();
      expect(documentText).toBe('cat cat dog cat');
      expect(cards().map(c => c.suggestion.startOffset)).toEqual([0, 12]);
      press('accept', 'cat-1');
      tick();
      expect(documentText).toBe('catX cat dog cat');
    }));

    it('keeps the second accept waiting when typing reaches the panel before the correction', fakeAsync(() => {
      open();
      press('accept', 'beta');
      show(`${TEXT} typed`);
      press('accept', 'omega');
      expect(corrections.length).toBe(1);
      expect(highlighted.flat()).toEqual([]);

      tick();
      expect(documentText).toBe('alpha better gamma delta gamma omega typed');
      expect(highlighted.at(-1)).toEqual(['alpha', 'gamma', 'omega']);
      press('accept', 'omega');
      expect(corrections.length).toBe(2);
      tick();
      expect(documentText).toBe('alpha better gamma delta gamma omegaX typed');
    }));

    it('frees the panel when typing and the correction land in one text', fakeAsync(() => {
      typed = ' typed';
      open();
      press('accept', 'beta');
      tick();
      typed = '';
      expect(documentText).toBe('alpha better gamma delta gamma omega typed');
      press('accept', 'omega');
      tick();
      expect(documentText).toBe('alpha better gamma delta gamma omegaX typed');
    }));

    it('puts the accepted card on the text typed since the last pass, highlights on or off', fakeAsync(() => {
      for (const highlights of [true, false]) {
        documentText = TEXT;
        corrections = [];
        open();
        fixture.componentInstance.highlightSuggestionsInDocument = highlights;
        show(`new ${TEXT}`);
        press('accept', 'beta');
        expect(corrections[0].startOffset).toBe(10);
        tick();
        expect(documentText).toBe('new alpha better gamma delta gamma omega');
        fixture.destroy();
      }
    }));

    it('sets every other card aside when the correction empties the document', fakeAsync(() => {
      documentText = 'alpha';
      rows = [['alpha', 'alpha', 0, ''], ['part', 'alp', 0]];
      open();
      press('accept', 'alpha');
      tick();
      expect(documentText).toBe('');
      expect(ids()).toEqual([]);
      expect(writes).toEqual(['alpha:Accepted', 'part:Outdated']);
    }));

    it('ignores an answer that comes twice, or after the panel is gone', fakeAsync(() => {
      open();
      press('accept', 'beta');
      tick();
      highlighted = [];
      corrections[0].applied!('other');
      expect(highlighted).toEqual([]);
      press('accept', 'omega');
      const pending = corrections[1];
      fixture.destroy();
      pending.applied!('other');
      expect(highlighted.flat()).toEqual([]);
      expect(writes).toEqual(['beta:Accepted', 'omega:Accepted']);
      tick();
    }));

    for (const failure of ['skips', 'fails-later'] as const) {
      it(`keeps the other cards usable when the text never arrives (the editor ${failure})`, fakeAsync(() => {
        editor = failure;
        open();
        voteDownAndStartNote('gamma-2');
        press('accept', 'beta');
        tick();
        fixture.detectChanges();

        expect(ids()).withContext('the skipped card is back in its place').toEqual(['alpha', 'beta', 'gamma-2', 'omega']);
        expect(writes).toEqual([]);
        expectVoteAndDraftKept('gamma-2');
        expect(highlighted.at(-1)).toEqual(['alpha', 'beta', 'gamma', 'omega']);

        editor = 'applies';
        press('accept', 'beta');
        tick();
        expect(documentText).toBe('alpha better gamma delta gamma omega');
        expect(ids()).toEqual(['alpha', 'gamma-2', 'omega']);
        expect(writes).toEqual(['beta:Accepted']);
      }));
    }

    it('sets a skipped card aside when its words are gone from the text', fakeAsync(() => {
      editor = 'fails-later';
      open();
      press('accept', 'beta');
      show(TEXT.replace('beta', 'four'));
      tick();
      fixture.detectChanges();
      expect(ids()).toEqual(['alpha', 'gamma-2', 'omega']);
      expect(writes).toEqual(['beta:Outdated']);
    }));

    it('puts a skipped card back before the one that followed it, whatever left the list meanwhile', fakeAsync(() => {
      editor = 'fails-later';
      open();
      press('accept', 'beta');
      press('dismiss', 'alpha');
      tick();
      fixture.detectChanges();
      expect(ids()).toEqual(['beta', 'gamma-2', 'omega']);
    }));

    it('keeps an open card on its own occurrence when typing and a dismissal land before the correction', fakeAsync(() => {
      documentText = 'cat dog end';
      rows = [['first', 'cat', 0], ['mid', 'dog', 4, 'cat dog'], ['last', 'end', 8]];
      open();
      press('accept', 'mid');
      show('x cat dog end');
      press('dismiss', 'last');
      corrections[0].applied!('x cat cat dog end');
      show('x cat cat dog end');
      expect(cards().map(c => [c.suggestion.id, c.suggestion.startOffset])).toEqual([['first', 2]]);
      fixture.destroy();
      tick();
    }));

    it('puts a skipped card back in its place when a history read replaced the cards meanwhile', fakeAsync(() => {
      editor = 'fails-later';
      open();
      press('accept', 'beta');
      const panel = fixture.componentInstance;
      panel.selectSubTab('history');
      panel.refreshHistory();
      panel.selectSubTab('run');
      tick();
      fixture.detectChanges();
      expect(ids()).toEqual(['alpha', 'beta', 'gamma-2', 'omega']);
    }));

    if (type === 'Proofread') {
      it('leaves a skipped card away when it was dismissed on the History tab meanwhile', fakeAsync(() => {
        editor = 'fails-later';
        open();
        const panel = fixture.componentInstance;
        const event = { suggestion: { ...cards()[1].suggestion }, result: panel.latestResult! };
        panel.onProofreadHistoryAccept(event);
        panel.onProofreadHistoryDismiss(event);
        tick();
        fixture.detectChanges();
        expect(ids()).toEqual(['alpha', 'gamma-2', 'omega']);
        expect(writes).toEqual(['beta:Dismissed']);
      }));

      it('accepts from the History tab only when the editor applied it, and keeps the other cards', fakeAsync(() => {
        open();
        const panel = fixture.componentInstance;
        const acceptInHistory = (id: string) => {
          const suggestion = { ...cards().find(c => c.suggestion.id === id)!.suggestion };
          panel.onProofreadHistoryAccept({ suggestion, result: panel.latestResult! });
          tick();
          fixture.detectChanges();
        };
        const omega = cards().at(-1);
        editor = 'fails-later';
        acceptInHistory('beta');
        expect(ids()).toEqual(['alpha', 'beta', 'gamma-2', 'omega']);
        expect(writes).toEqual([]);

        editor = 'applies';
        acceptInHistory('beta');
        expect(documentText).toBe('alpha better gamma delta gamma omega');
        expect(ids()).toEqual(['alpha', 'gamma-2', 'omega']);
        expect(cards().at(-1)).toBe(omega);
        expect(cards().map(c => wordAt(c.suggestion))).toEqual(['alpha', 'gamma', 'omega']);
        expect(writes).toEqual(['beta:Accepted']);

        acceptInHistory('gamma-2');
        expect(documentText).toBe('alpha better gamma delta gammaX omega');
        expect(ids()).withContext('its word still occurs elsewhere').toEqual(['alpha', 'omega']);
      }));
    }

    it('keeps every other card when the author typed on both sides of the accepted one', fakeAsync(() => {
      documentText = 'cat dog cat dog';
      rows = [['first', 'cat', 0], ['mid', 'dog', 4, 'cat dog'], ['third', 'cat', 8], ['last', 'dog', 12]];
      open();
      press('accept', 'mid');
      corrections[0].applied!('x cat cat dog cat dog z');
      show('x cat cat dog cat dog z');
      expect(ids()).toEqual(['first', 'third', 'last']);
      expect(cards().map(c => c.suggestion.startOffset)).toEqual([2, 14, 18]);
      expect(writes).toEqual(['mid:Accepted']);
      fixture.destroy();
      tick();
    }));

    it('lets a thumbs-down finish when Dismiss removes its card before the server answers', fakeAsync(() => {
      open();
      const card = fixture.debugElement.queryAll(By.directive(SuggestionCardComponent))
        .find(d => (d.componentInstance as SuggestionCardComponent).suggestion.id === 'beta')!;
      (card.nativeElement.querySelector('[data-testid="fw-down"]') as HTMLButtonElement).click();
      const vote = http.expectOne(r => r.method === 'POST' && r.url === '/api/feedback');

      press('dismiss', 'beta');

      expect(ids()).toEqual(['alpha', 'gamma-2', 'omega']);
      expect(writes).toEqual(['beta:Dismissed']);
      expect(vote.cancelled).toBeFalse();
      expect([vote.request.body.targetId, vote.request.body.verdict]).toEqual(['beta', 'down']);
      vote.flush({ id: 'fb', verdict: 'down', text: null });
      fixture.detectChanges();
      expect(ids()).toEqual(['alpha', 'gamma-2', 'omega']);
    }));

    it('keeps the other cards when storing the outcome fails', fakeAsync(() => {
      patchFails = true;
      open();
      voteDownAndStartNote('gamma-2');
      press('accept', 'beta');
      tick();
      expect(ids()).toEqual(['alpha', 'gamma-2', 'omega']);
      expectVoteAndDraftKept('gamma-2');
    }));

    it('sets aside a card whose own words the accept replaced', fakeAsync(() => {
      rows = [ALPHA, BETA, ['overlap', 'beta gamma', 6], OMEGA];
      open();
      press('accept', 'beta');
      expect(ids()).toEqual(['alpha', 'overlap', 'omega']);
      tick();
      expect(ids()).toEqual(['alpha', 'omega']);
      expect(writes).toEqual(['beta:Accepted', 'overlap:Outdated']);
      expect(highlighted.at(-1)).toEqual(['alpha', 'omega']);
    }));

    it('leaves nothing waiting after a chapter switch made before the text arrives', fakeAsync(() => {
      open();
      press('accept', 'beta');
      const abandoned = corrections[0];
      editor = 'fails-later';

      // The new chapter holds the same text, so no change of text ends the wait.
      rows = [['next', 'omega', 29], ['next-2', 'alpha', 0]];
      for (const [name, value] of Object.entries({ chapterId: 'c2', documentChapterId: 'c2' })) {
        fixture.componentRef.setInput(name, value);
      }
      fixture.detectChanges();
      expect(ids()).toEqual(['next', 'next-2']);
      expect(highlighted.at(-1)).toEqual(['omega', 'alpha']);

      editor = 'applies';
      press('accept', 'next');
      expect(corrections.length).withContext('the new chapter accepts at once').toBe(2);
      highlighted = [];
      abandoned.notApplied!();
      expect(highlighted).withContext('the old correction does not answer for the new one').toEqual([]);
      http.match(() => true);
      fixture.destroy();
      tick();
    }));

    it('does nothing when the panel is gone before the editor answers', fakeAsync(() => {
      editor = 'fails-later';
      open();
      press('accept', 'beta');
      fixture.destroy();
      highlighted = [];
      expect(() => tick()).not.toThrow();
      expect(highlighted).toEqual([]);
      expect(writes).toEqual([]);
    }));
  });
}
