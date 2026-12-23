import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { AnalysisHistoryTabComponent } from './analysis-history-tab.component';
import { ANALYSIS_TYPES, ANALYSIS_TYPE_LABELS, AnalysisResultDto, AnalysisSuggestionDto } from '../../core/models/analysis';
import { LinguisticAnalysis } from '../../core/models/language-engine';
import { LineEditParserService } from '../../core/services/line-edit-parser.service';
import { SuggestionKeyService } from '../../core/services/suggestion-key.service';
import { FeedbackService } from '../../core/services/feedback.service';
import { proofreadDiff } from '../../core/utils/proofread-diff';
import { runString } from '../../core/i18n/run-strings';


function makeLinguisticResult(
  linguisticData: Partial<LinguisticAnalysis>,
  overrides: Partial<AnalysisResultDto> = {}
): AnalysisResultDto {
  return {
    id: 'r-ling',
    chapterId: 'chap-1',
    jobId: null,
    type: 'LinguisticAnalysis',
    analysisType: 'LinguisticAnalysis',
    resultText: '',
    createdAt: new Date().toISOString(),
    scope: 'Chapter',
    structuredResult: JSON.stringify(linguisticData),
    sceneId: null,
    bookId: 'book-1',
    language: 'he',
    status: 'Active',
    proofreadNoChangesHint: false,
    suggestions: [],
    ...overrides,
  };
}

// A full, well-formed LiteraryAnalysisResult JSON (camelCase, matching the backend shape). The backend
// stores this re-serialized into resultText; the History tab must route it to app-literary-result, not
// the generic metric-cards / raw textResult block.
const LITERARY_JSON = JSON.stringify({
  themes: [{ name: 'Isolation', description: 'Loneliness.', significance: 'major' }],
  tone: 'Melancholic',
  toneDescription: 'Wistful throughout.',
  narrativeVoice: 'First person',
  narrativeVoiceDescription: 'Confessional narrator.',
  rhetoricalDevices: [{ name: 'Metaphor', example: 'The city was a beast.', effect: 'Menace.' }],
  moodProgression: 'Somber to hopeful.',
  summary: 'A reflective chapter on solitude.',
});

function makeLiteraryResult(
  resultText: string | null = LITERARY_JSON,
  overrides: Partial<AnalysisResultDto> = {}
): AnalysisResultDto {
  return {
    id: 'r-lit',
    chapterId: 'chap-1',
    jobId: null,
    type: 'LiteraryAnalysis',
    analysisType: 'LiteraryAnalysis',
    resultText: resultText ?? '',
    createdAt: new Date().toISOString(),
    scope: 'Chapter',
    structuredResult: null,
    sceneId: null,
    bookId: 'book-1',
    language: 'he',
    status: 'Active',
    proofreadNoChangesHint: false,
    suggestions: [],
    ...overrides,
  };
}


describe('AnalysisHistoryTabComponent – linguistic rendering', () => {
  let component: AnalysisHistoryTabComponent;
  let fixture: ComponentFixture<AnalysisHistoryTabComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AnalysisHistoryTabComponent],
      providers: [
        // An eligible suggestion card mounts the feedback widget, which injects this.
        { provide: FeedbackService, useValue: {} },
        LineEditParserService,
        SuggestionKeyService,
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(AnalysisHistoryTabComponent);
    component = fixture.componentInstance;
    // Minimal required inputs so ngOnChanges does not throw.
    component.history = [];
    component.analysisTypes = [];
    fixture.detectChanges();
  });

  function loadResult(result: AnalysisResultDto): void {
    component.history = [result];
    fixture.detectChanges();
  }


  describe('deviations', () => {
    it('renders one deviation-row per deviation', () => {
      const result = makeLinguisticResult({
        deviations: [
          { metric: 'averageSentenceLength', sceneValue: 12, chapterBaseline: 8, note: 'Long sentences' },
          { metric: 'sentenceCount', sceneValue: 5, chapterBaseline: 10, note: 'Few sentences' },
          { metric: 'wordCount', sceneValue: 300, chapterBaseline: 250, note: '' },
        ],
      });
      loadResult(result);

      const rows = fixture.debugElement.queryAll(By.css('[data-testid="deviation-row"]'));
      expect(rows.length).toBe(3);
    });

    it('renders metric label, scene value, chapter baseline and note for each deviation', () => {
      const result = makeLinguisticResult({
        deviations: [
          { metric: 'averageSentenceLength', sceneValue: 15, chapterBaseline: 9, note: 'Very long' },
          { metric: 'sentenceCount', sceneValue: 3, chapterBaseline: 7, note: 'Too few' },
        ],
      });
      loadResult(result);

      const rows = fixture.debugElement.queryAll(By.css('[data-testid="deviation-row"]'));
      expect(rows.length).toBe(2);

      const firstRowEl: HTMLElement = rows[0].nativeElement;
      expect(firstRowEl.querySelector('.deviation-metric')?.textContent).toContain('אורך משפט ממוצע');
      // Raw numbers appear inside the muted suffix span inside .deviation-values.
      expect(firstRowEl.querySelector('.deviation-values')?.textContent).toContain('15');
      expect(firstRowEl.querySelector('.deviation-values')?.textContent).toContain('9');
      expect(firstRowEl.querySelector('.deviation-note')?.textContent).toContain('Very long');

      const secondRowEl: HTMLElement = rows[1].nativeElement;
      expect(secondRowEl.querySelector('.deviation-metric')?.textContent).toContain('מספר משפטים');
      expect(secondRowEl.querySelector('.deviation-values')?.textContent).toContain('3');
      expect(secondRowEl.querySelector('.deviation-values')?.textContent).toContain('7');
      expect(secondRowEl.querySelector('.deviation-note')?.textContent).toContain('Too few');
    });

    it('renders a friendly comparison phrase as the main deviation-values text (he)', () => {
      // 0.52 vs 0.48: rel = 0.04/0.48 = 0.083 -> slightly-lower in Hebrew
      const result = makeLinguisticResult({
        deviations: [
          { metric: 'lexicalDensity', sceneValue: 0.44, chapterBaseline: 0.48, note: '' },
          { metric: 'averageSentenceLength', sceneValue: 15, chapterBaseline: 9, note: '' },
        ],
      }, { language: 'he' });
      loadResult(result);

      const rows = fixture.debugElement.queryAll(By.css('[data-testid="deviation-row"]'));

      // Chapter-scope result (sceneId null) compares against the BOOK, so phrases read "בספר".
      // rel for first: |0.44-0.48|/0.48 = 0.083 -> slightly-lower
      expect(rows[0].nativeElement.querySelector('.deviation-values')?.textContent)
        .toContain('מעט נמוך מהרגיל בספר');
      // rel for second: |15-9|/9 = 0.67 -> much-higher
      expect(rows[1].nativeElement.querySelector('.deviation-values')?.textContent)
        .toContain('גבוה בהרבה מהרגיל בספר');
    });

    it('renders a friendly comparison phrase as the main deviation-values text (en)', () => {
      const result = makeLinguisticResult({
        deviations: [
          // rel = |15-9|/9 = 0.67 -> much-higher
          { metric: 'averageSentenceLength', sceneValue: 15, chapterBaseline: 9, note: '' },
          // rel = 0 -> same
          { metric: 'sentenceCount', sceneValue: 10, chapterBaseline: 10, note: '' },
        ],
      }, { language: 'en' });
      loadResult(result);

      const rows = fixture.debugElement.queryAll(By.css('[data-testid="deviation-row"]'));
      // Chapter-scope result compares against the BOOK, so phrases read "the book's usual".
      expect(rows[0].nativeElement.querySelector('.deviation-values')?.textContent)
        .toContain("much above the book's usual");
      expect(rows[1].nativeElement.querySelector('.deviation-values')?.textContent)
        .toContain("about the same as the book's usual");
    });

    it('shows raw numbers in the muted suffix inside deviation-values', () => {
      const result = makeLinguisticResult({
        deviations: [
          { metric: 'averageSentenceLength', sceneValue: 15, chapterBaseline: 9, note: '' },
        ],
      }, { language: 'he' });
      loadResult(result);

      const row = fixture.debugElement.query(By.css('[data-testid="deviation-row"]'));
      const rawSpan = row.nativeElement.querySelector('.deviation-values-raw') as HTMLElement | null;
      expect(rawSpan).not.toBeNull();
      expect(rawSpan?.textContent).toContain('15');
      expect(rawSpan?.textContent).toContain('9');
      // Hebrew raw-vs separator
      expect(rawSpan?.textContent).toContain('לעומת');
    });
  });

  // Consistency issues are navigable, dismissable suggestion cards driven by result.suggestions
  // (category consistency-*), not linguistic-result chips; the shared linguistic view must not render
  // chip markup.

  describe('consistency chips removed from the shared linguistic view', () => {
    it('does NOT render consistency-row / consistency-type chips even when consistencyIssues is present', () => {
      const result = makeLinguisticResult({
        consistencyIssues: [
          { type: 'register', span: 'span1', description: 'desc1' },
          { type: 'tense', span: 'span2', description: 'desc2' },
          { type: 'pov', span: 'span3', description: 'desc3' },
        ],
      });
      loadResult(result);

      expect(fixture.debugElement.queryAll(By.css('[data-testid="consistency-row"]')).length).toBe(0);
      expect(fixture.debugElement.queryAll(By.css('[data-testid="consistency-type"]')).length).toBe(0);
      expect(fixture.debugElement.query(By.css('[data-testid="consistency-empty"]'))).toBeNull();
    });
  });

  describe('empty states', () => {
    it('renders [data-testid="deviations-empty"] and no deviation-rows when deviations is empty', () => {
      const result = makeLinguisticResult({
        deviations: [],
        consistencyIssues: [{ type: 'register', span: '', description: 'desc' }],
      });
      loadResult(result);

      const empty = fixture.debugElement.query(By.css('[data-testid="deviations-empty"]'));
      expect(empty).not.toBeNull();

      const rows = fixture.debugElement.queryAll(By.css('[data-testid="deviation-row"]'));
      expect(rows.length).toBe(0);
    });

    it('renders the deviations block (with rows) when deviations are present', () => {
      const result = makeLinguisticResult({
        deviations: [{ metric: 'wordCount', sceneValue: 100, chapterBaseline: 80, note: '' }],
        consistencyIssues: [],
      });
      loadResult(result);

      const rows = fixture.debugElement.queryAll(By.css('[data-testid="deviation-row"]'));
      expect(rows.length).toBe(1);
    });

    it('renders the deviations empty-state message when deviations are empty', () => {
      const result = makeLinguisticResult({ deviations: [], consistencyIssues: [] });
      loadResult(result);

      const devEmpty = fixture.debugElement.query(By.css('[data-testid="deviations-empty"]'));
      expect(devEmpty).not.toBeNull();

      const devRows = fixture.debugElement.queryAll(By.css('[data-testid="deviation-row"]'));
      expect(devRows.length).toBe(0);
    });
  });

  describe('consistency suggestion cards in history (LinguisticAnalysis)', () => {
    function makeConsistencyDto(id: string, outcome: string | null = null) {
      return {
        id,
        analysisResultId: 'r-ling',
        originalText: 'She looked at him.',
        suggestedText: '',
        startOffset: 0,
        endOffset: 18,
        reason: 'POV shift',
        category: 'consistency-pov',
        explanation: null,
        outcome,
        orderIndex: 0,
        contextBefore: null,
        contextAfter: null,
      };
    }

    it('renders a read-only consistency card for each consistency-* suggestion in history', () => {
      const result = makeLinguisticResult(
        { deviations: [], consistencyIssues: [] },
        {
          id: 'r-ling',
          suggestions: [makeConsistencyDto('cs-1')],
        }
      );
      loadResult(result);

      const container = fixture.debugElement.query(By.css('[data-testid="consistency-history"]'));
      expect(container).not.toBeNull();
      const cards = fixture.debugElement.queryAll(
        By.css('[data-testid="consistency-history"] app-suggestion-card')
      );
      expect(cards.length).toBe(1);
    });

    it('consistency history block is absent when there are no consistency-* suggestions', () => {
      // A LineEdit suggestion (exact match "consistency", not prefixed) must NOT appear.
      const lineEditConsistency = {
        id: 'le-1',
        analysisResultId: 'r-ling',
        originalText: 'he walked.',
        suggestedText: 'he strode.',
        startOffset: 0,
        endOffset: 10,
        reason: null,
        category: 'consistency',  // exact match, NOT 'consistency-*'
        explanation: null,
        outcome: null,
        orderIndex: 0,
        contextBefore: null,
        contextAfter: null,
      };
      const result = makeLinguisticResult(
        { deviations: [], consistencyIssues: [] },
        { id: 'r-ling', suggestions: [lineEditConsistency] }
      );
      loadResult(result);

      expect(fixture.debugElement.query(By.css('[data-testid="consistency-history"]'))).toBeNull();
    });

    it('filteredConsistencySuggestionsWithStatusForCurrent returns empty for non-LinguisticAnalysis result', () => {
      const nonLing: AnalysisResultDto = {
        id: 'r-pr',
        chapterId: 'chap-1',
        jobId: null,
        type: 'Proofread',
        analysisType: 'Proofread',
        resultText: '',
        createdAt: new Date().toISOString(),
        scope: 'Chapter',
        structuredResult: null,
        sceneId: null,
        bookId: 'book-1',
        language: 'he',
        status: 'Active',
        proofreadNoChangesHint: false,
        suggestions: [makeConsistencyDto('cs-x')],
      };
      loadResult(nonLing);

      expect(component.filteredConsistencySuggestionsWithStatusForCurrent.length).toBe(0);
    });

    it('dismissed outcome is reflected as status=dismissed on the history card', () => {
      const result = makeLinguisticResult(
        { deviations: [], consistencyIssues: [] },
        {
          id: 'r-ling',
          suggestions: [makeConsistencyDto('cs-2', 'Dismissed')],
        }
      );
      loadResult(result);

      const items = component.filteredConsistencySuggestionsWithStatusForCurrent;
      expect(items.length).toBe(1);
      expect(items[0].status).toBe('dismissed');
    });

    it('pending consistency suggestion has status=pending in history', () => {
      const result = makeLinguisticResult(
        { deviations: [], consistencyIssues: [] },
        {
          id: 'r-ling',
          suggestions: [makeConsistencyDto('cs-3', null)],
        }
      );
      loadResult(result);

      const items = component.filteredConsistencySuggestionsWithStatusForCurrent;
      expect(items.length).toBe(1);
      expect(items[0].status).toBe('pending');
    });

    it('consistencyCardLang returns "he" for a Hebrew LinguisticAnalysis history item', () => {
      const result = makeLinguisticResult(
        { deviations: [] },
        { id: 'r-ling', language: 'he' }
      );
      loadResult(result);
      expect(component.consistencyCardLang).toBe('he');
    });

    it('consistencyCardLang returns "en" for an English LinguisticAnalysis history item', () => {
      const result = makeLinguisticResult(
        { deviations: [] },
        { id: 'r-ling', language: 'en' }
      );
      loadResult(result);
      expect(component.consistencyCardLang).toBe('en');
    });
  });

  describe('unreliable proofread in history', () => {
    function makeProofreadSuggestionDto(id: string, orderIndex = 0) {
      return {
        id,
        analysisResultId: 'r-pr',
        originalText: 'teh',
        suggestedText: 'the',
        startOffset: 0,
        endOffset: 3,
        reason: 'Spelling',
        category: null,
        explanation: null,
        outcome: null,
        orderIndex,
        contextBefore: null,
        contextAfter: null,
      };
    }

    function makeProofreadResult(overrides: Partial<AnalysisResultDto> = {}): AnalysisResultDto {
      return {
        id: 'r-pr',
        chapterId: 'chap-1',
        jobId: null,
        type: 'Proofread',
        analysisType: 'Proofread',
        resultText: 'the dropped raw text',
        createdAt: new Date().toISOString(),
        scope: 'Chapter',
        structuredResult: null,
        sceneId: null,
        bookId: 'book-1',
        language: 'he',
        status: 'Active',
        proofreadNoChangesHint: false,
        suggestions: [makeProofreadSuggestionDto('ps-1'), makeProofreadSuggestionDto('ps-2', 1)],
        ...overrides,
      };
    }

    it('unreliable: shows ONLY the warning (no cards, no "what happened" block, no raw list/single)', () => {
      // The History chrome (warning copy, "what happened" heading) follows bookLanguage; assert the en copy.
      component.bookLanguage = 'en';
      const result = makeProofreadResult({ proofreadResultUnreliable: true });
      loadResult(result);

      // Warning paragraph present.
      const hint = fixture.debugElement.query(By.css('.proofread-length-hint'));
      expect(hint).not.toBeNull();
      expect(hint.nativeElement.textContent).toContain('We could not produce a reliable proofread');

      // Proofread cards / "what happened" block absent.
      expect(fixture.debugElement.queryAll(By.css('app-suggestion-card')).length).toBe(0);
      const headings = fixture.debugElement
        .queryAll(By.css('h4'))
        .map(h => (h.nativeElement.textContent || '').trim());
      expect(headings).not.toContain('Suggestions: what happened');

      // Raw resultText fallback absent.
      expect(fixture.debugElement.query(By.css('.analysis-list'))).toBeNull();
      expect(fixture.debugElement.query(By.css('.analysis-single'))).toBeNull();
    });

    it('reliable proofread with suggestions: cards render and the warning is absent (control)', () => {
      const result = makeProofreadResult({ proofreadResultUnreliable: false });
      loadResult(result);

      const cards = fixture.debugElement.queryAll(By.css('app-suggestion-card'));
      expect(cards.length).toBe(2);

      expect(fixture.debugElement.query(By.css('.proofread-length-hint'))).toBeNull();
    });

    it('an empty server list shows no suggestions even when resultText differs from the document', () => {
      component.documentText = 'teh dropped raw text';
      loadResult(makeProofreadResult({ suggestions: [] }));

      expect(component.proofreadSuggestionsForHistory).toEqual([]);
    });

    it('a result with no list (a streaming run built client-side) is diffed against the document', () => {
      component.documentText = 'teh dropped raw text';
      const result = makeProofreadResult({ id: '' });
      delete (result as Partial<AnalysisResultDto>).suggestions;
      loadResult(result);

      const shown = component.proofreadSuggestionsForHistory;
      expect(shown.length).toBeGreaterThan(0);
      expect(shown).toEqual(proofreadDiff('teh dropped raw text', 'the dropped raw text'));
    });
  });

  describe('linguistic-view section visibility', () => {
    it('does NOT render [data-testid="linguistic-view"] for a non-LinguisticAnalysis result', () => {
      const nonLing: AnalysisResultDto = {
        id: 'r-pr',
        chapterId: 'chap-1',
        jobId: null,
        type: 'Proofread',
        analysisType: 'Proofread',
        resultText: 'Some proofread result.',
        createdAt: new Date().toISOString(),
        scope: 'Chapter',
        structuredResult: null,
        sceneId: null,
        bookId: 'book-1',
        language: 'he',
        status: 'Active',
        proofreadNoChangesHint: false,
        suggestions: [],
      };
      loadResult(nonLing);

      const view = fixture.debugElement.query(By.css('[data-testid="linguistic-view"]'));
      expect(view).toBeNull();
    });

    it('renders [data-testid="linguistic-view"] with dir=rtl for a Hebrew LinguisticAnalysis result', () => {
      const result = makeLinguisticResult({ deviations: [], consistencyIssues: [] }, { language: 'he' });
      loadResult(result);

      const view = fixture.debugElement.query(By.css('[data-testid="linguistic-view"]'));
      expect(view).not.toBeNull();
      expect(view.nativeElement.getAttribute('dir')).toBe('rtl');
    });

    it('renders [data-testid="linguistic-view"] with dir=ltr for an English LinguisticAnalysis result', () => {
      const result = makeLinguisticResult({ deviations: [], consistencyIssues: [] }, { language: 'en' });
      loadResult(result);

      const view = fixture.debugElement.query(By.css('[data-testid="linguistic-view"]'));
      expect(view).not.toBeNull();
      expect(view.nativeElement.getAttribute('dir')).toBe('ltr');
    });

    it('suppresses raw resultText blob (.analysis-list and .analysis-single) when analysisType is LinguisticAnalysis', () => {
      const rawBlob = '{"syntaxMetrics":{"sentenceCount":3},"summary":"raw"}';
      const result = makeLinguisticResult(
        { deviations: [], consistencyIssues: [] },
        { resultText: rawBlob, structuredResult: rawBlob }
      );
      loadResult(result);

      const linguisticView = fixture.debugElement.query(By.css('[data-testid="linguistic-view"]'));
      expect(linguisticView).not.toBeNull();

      const list = fixture.debugElement.query(By.css('.analysis-list'));
      expect(list).toBeNull();

      const single = fixture.debugElement.query(By.css('.analysis-single'));
      expect(single).toBeNull();
    });
  });

  // Fixtures here are chapter-scope (scope 'Chapter', sceneId null), which compares against the BOOK,
  // so the deviations section title reads "from book" / "מהספר".
  describe('localization parity', () => {
    it('uses Hebrew section labels by default', () => {
      const result = makeLinguisticResult({ deviations: [], consistencyIssues: [] }, { language: 'he' });
      loadResult(result);

      const devsBlock = fixture.debugElement.query(By.css('[data-testid="linguistic-deviations"]'));
      expect(devsBlock.nativeElement.textContent).toContain('חריגות סגנון מהספר');

      // The consistency block was removed from this shared view (now suggestion-card driven).
      expect(fixture.debugElement.query(By.css('[data-testid="linguistic-consistency"]'))).toBeNull();
    });

    it('uses English section labels when language is "en"', () => {
      const result = makeLinguisticResult({ deviations: [], consistencyIssues: [] }, { language: 'en' });
      loadResult(result);

      const devsBlock = fixture.debugElement.query(By.css('[data-testid="linguistic-deviations"]'));
      expect(devsBlock.nativeElement.textContent).toContain('Style deviations from book');

      expect(fixture.debugElement.query(By.css('[data-testid="linguistic-consistency"]'))).toBeNull();
    });

    it('uses English section labels when language starts with "en" (e.g. "en-US")', () => {
      const result = makeLinguisticResult({ deviations: [], consistencyIssues: [] }, { language: 'en-US' });
      loadResult(result);

      const devsBlock = fixture.debugElement.query(By.css('[data-testid="linguistic-deviations"]'));
      expect(devsBlock.nativeElement.textContent).toContain('Style deviations from book');
    });
  });

  // A historical LiteraryAnalysis result routes to app-literary-result (the Run tab's renderer) and
  // never falls through to the generic metric-cards path or the raw textResult fallback.

  describe('literary rendering in history (LiteraryAnalysis)', () => {
    it('routes a historical LiteraryAnalysis result to app-literary-result with parsed sections', () => {
      loadResult(makeLiteraryResult());

      expect(fixture.debugElement.query(By.css('app-literary-result'))).not.toBeNull();
      const view = fixture.debugElement.query(By.css('[data-testid="literary-view"]'));
      expect(view).not.toBeNull();
      expect(fixture.debugElement.query(By.css('[data-testid="literary-summary"]'))).not.toBeNull();
      expect(fixture.debugElement.query(By.css('[data-testid="theme-row"]'))).not.toBeNull();
    });

    it('does NOT dump the raw resultText JSON through the generic metric-cards / textResult block', () => {
      // structuredResult set too, to prove the metric-cards path is also excluded for Literary.
      loadResult(makeLiteraryResult(LITERARY_JSON, { structuredResult: LITERARY_JSON }));

      expect(fixture.debugElement.query(By.css('.metric-cards'))).toBeNull();
      expect(fixture.debugElement.query(By.css('.analysis-list'))).toBeNull();
      expect(fixture.debugElement.query(By.css('.analysis-single'))).toBeNull();

      // The raw JSON must not appear verbatim anywhere outside the (hidden) raw toggle <pre>.
      const host = fixture.nativeElement as HTMLElement;
      expect(host.textContent).not.toContain('"rhetoricalDevices"');
    });

    it('renders the literary view with dir=rtl for a Hebrew historical result', () => {
      loadResult(makeLiteraryResult(LITERARY_JSON, { language: 'he' }));

      const view = fixture.debugElement.query(By.css('[data-testid="literary-view"]'));
      expect(view).not.toBeNull();
      expect(view.nativeElement.getAttribute('dir')).toBe('rtl');
    });

    it('renders the literary view with dir=ltr for an English historical result', () => {
      loadResult(makeLiteraryResult(LITERARY_JSON, { language: 'en' }));

      const view = fixture.debugElement.query(By.css('[data-testid="literary-view"]'));
      expect(view).not.toBeNull();
      expect(view.nativeElement.getAttribute('dir')).toBe('ltr');
    });

    it('falls back gracefully (parse-error note, no throw, no generic raw block) for malformed Literary resultText', () => {
      expect(() => loadResult(makeLiteraryResult('{ not valid json'))).not.toThrow();

      expect(fixture.debugElement.query(By.css('[data-testid="literary-parse-error"]'))).not.toBeNull();
      // Still must not fall through to the generic raw block.
      expect(fixture.debugElement.query(By.css('.analysis-single'))).toBeNull();
      expect(fixture.debugElement.query(By.css('.analysis-list'))).toBeNull();
    });

    it('does NOT render app-literary-result content for a non-LiteraryAnalysis result', () => {
      // app-literary-result is always in the DOM (host element), but its view section must be absent.
      loadResult(makeLinguisticResult({ deviations: [], consistencyIssues: [] }));

      expect(fixture.debugElement.query(By.css('[data-testid="literary-view"]'))).toBeNull();
    });
  });

  // A free-text (Custom / Summarization) history result renders as Markdown, so literal **/* markers do not
  // survive on screen, and the structured branches (Linguistic / Literary) stay excluded.

  describe('free-text (Custom) Markdown result in history', () => {
    function makeCustomResult(resultText: string, overrides: Partial<AnalysisResultDto> = {}): AnalysisResultDto {
      return {
        id: 'r-custom',
        chapterId: 'chap-1',
        jobId: null,
        type: 'Custom',
        analysisType: 'Custom',
        resultText,
        createdAt: new Date().toISOString(),
        scope: 'Chapter',
        structuredResult: null,
        sceneId: null,
        bookId: 'book-1',
        language: 'he',
        status: 'Active',
        proofreadNoChangesHint: false,
        suggestions: [],
        ...overrides,
      };
    }

    it('renders a past Custom result via app-markdown-text with no literal ** in the host text', () => {
      loadResult(makeCustomResult('**1. הדילמה:**\n* קושי ראשון\n* קושי שני'));

      const md = fixture.debugElement.query(By.css('[data-testid="history-markdown-result"]'));
      expect(md).not.toBeNull();
      expect(md.nativeElement.querySelector('strong')).not.toBeNull();
      const host = fixture.nativeElement as HTMLElement;
      expect(host.textContent).not.toContain('**');
      // Not routed through the old plain-text fallback.
      expect(fixture.debugElement.query(By.css('.analysis-list'))).toBeNull();
      expect(host.querySelector('p.analysis-single')).toBeNull();
    });

    it('does NOT route a LinguisticAnalysis history result through the markdown component', () => {
      loadResult(makeLinguisticResult({ deviations: [], consistencyIssues: [] }));
      expect(fixture.debugElement.query(By.css('[data-testid="history-markdown-result"]'))).toBeNull();
    });

    it('does NOT route a LiteraryAnalysis history result through the markdown component', () => {
      loadResult(makeLiteraryResult());
      expect(fixture.debugElement.query(By.css('[data-testid="history-markdown-result"]'))).toBeNull();
    });
  });

  // Proofread history cards receive [lang]="chromeLang", so Hebrew books show Hebrew rationale labels,
  // not the default English.

  describe('f01: proofread history card renders Hebrew labels for a Hebrew book', () => {
    function makeProofreadResultWithSuggestion(language: string, suggestion: Partial<AnalysisSuggestionDto> = {}): AnalysisResultDto {
      return {
        id: 'r-pf-lang',
        chapterId: 'chap-1',
        jobId: null,
        type: 'Proofread',
        analysisType: 'Proofread',
        resultText: '',
        createdAt: new Date().toISOString(),
        scope: 'Chapter',
        structuredResult: null,
        sceneId: null,
        bookId: 'book-1',
        language,
        status: 'Active',
        proofreadNoChangesHint: false,
        suggestions: [
          {
            id: 'ps-lang-1',
            analysisResultId: 'r-pf-lang',
            originalText: 'הוא הלך',
            suggestedText: 'הוא צעד',
            startOffset: 0,
            endOffset: 7,
            reason: 'מילה חלשה',
            category: null,
            explanation: null,
            outcome: null,
            orderIndex: 0,
            contextBefore: null,
            contextAfter: null,
            ...suggestion,
          }
        ],
      };
    }

    it('copies ruleId from a checker row and leaves it unset on a model row', () => {
      const checker = makeProofreadResultWithSuggestion('he', { category: 'ktiv-male', ruleId: 'ktiv-male' });
      expect((component as any).mapDtoSuggestionsForHistory(checker)[0].ruleId).toBe('ktiv-male');
      const model = makeProofreadResultWithSuggestion('he', { category: 'word', ruleId: null });
      expect((component as any).mapDtoSuggestionsForHistory(model)[0].ruleId).toBeUndefined();
    });

    it('a proofread history card labels its class code in the book language', () => {
      component.bookLanguage = 'he';
      loadResult(makeProofreadResultWithSuggestion('he', { category: 'pun' }));
      const chip = fixture.debugElement.query(By.css('.suggestions-list .suggestion-category'));
      expect(chip.nativeElement.textContent.trim()).toBe('פיסוק');

      component.bookLanguage = 'en';
      loadResult(makeProofreadResultWithSuggestion('en', { id: 'ps-lang-2', category: 'pun' }));
      const enChip = fixture.debugElement.query(By.css('.suggestions-list .suggestion-category'));
      expect(enChip.nativeElement.textContent.trim()).toBe('Punctuation');
    });

    it('a proofread history card with an unknown code shows no chip', () => {
      component.bookLanguage = 'he';
      loadResult(makeProofreadResultWithSuggestion('he', { category: 'not-a-proofread-code' }));
      expect(fixture.debugElement.query(By.css('.suggestions-list app-suggestion-card'))).not.toBeNull();
      expect(fixture.debugElement.query(By.css('.suggestions-list .suggestion-category'))).toBeNull();
    });

    it('chromeLang returns "he" when bookLanguage is "he"', () => {
      component.bookLanguage = 'he';
      expect(component.chromeLang).toBe('he');
    });

    it('chromeLang returns "he" when bookLanguage is null (default)', () => {
      component.bookLanguage = null;
      expect(component.chromeLang).toBe('he');
    });

    it('proofread history card on a Hebrew book renders Hebrew rationale toggle label (נימוק)', () => {
      component.bookLanguage = 'he';
      loadResult(makeProofreadResultWithSuggestion('he'));

      // The suggestion card's rationale toggle must use the Hebrew label.
      const rationaleToggle = fixture.debugElement.query(By.css('.suggestions-list .rationale-toggle'));
      expect(rationaleToggle).not.toBeNull();
      expect(rationaleToggle.nativeElement.textContent).toContain('נימוק');
    });

    it('proofread history card on an English book renders English rationale toggle label (Rationale)', () => {
      component.bookLanguage = 'en';
      loadResult(makeProofreadResultWithSuggestion('en'));

      const rationaleToggle = fixture.debugElement.query(By.css('.suggestions-list .rationale-toggle'));
      expect(rationaleToggle).not.toBeNull();
      expect(rationaleToggle.nativeElement.textContent).toContain('Rationale');
    });
  });

  // The analysis-type labels in the History chrome (item tab + current-item header) follow the
  // host-threaded bookLanguage: an English book renders 'Proofread' from the shared
  // ANALYSIS_TYPE_LABELS map, not the Hebrew 'הגהה'.

  describe('c05: history type labels follow bookLanguage (he/en parity)', () => {
    function makeProofreadHistoryItem(language: string): AnalysisResultDto {
      return {
        id: 'r-c05',
        chapterId: 'chap-1',
        jobId: null,
        type: 'Proofread',
        analysisType: 'Proofread',
        resultText: '',
        createdAt: new Date().toISOString(),
        scope: 'Chapter',
        structuredResult: null,
        sceneId: null,
        bookId: 'book-1',
        language,
        status: 'Active',
        proofreadNoChangesHint: false,
        suggestions: [],
      };
    }

    it('defaults the current-item header to the HEBREW type label when bookLanguage is absent (guard baseline)', () => {
      component.bookLanguage = null;
      loadResult(makeProofreadHistoryItem('he'));

      const header = fixture.debugElement.query(By.css('article.result-view > h4'));
      expect(header).not.toBeNull();
      expect(header.nativeElement.textContent).toContain(ANALYSIS_TYPE_LABELS['he']['Proofread']); // 'הגהה'
    });

    it('renders the ENGLISH type label in the current-item header (not Hebrew) for an English book', () => {
      component.bookLanguage = 'en';
      loadResult(makeProofreadHistoryItem('en'));

      const header = fixture.debugElement.query(By.css('article.result-view > h4'));
      expect(header).not.toBeNull();
      expect(header.nativeElement.textContent).toContain(ANALYSIS_TYPE_LABELS['en']['Proofread']); // 'Proofread'
      expect(header.nativeElement.textContent).not.toContain(ANALYSIS_TYPE_LABELS['he']['Proofread']); // 'הגהה'
    });

    it('renders the ENGLISH type label in the history item tab (not Hebrew) for an English book', () => {
      component.bookLanguage = 'en';
      loadResult(makeProofreadHistoryItem('en'));

      const tab = fixture.debugElement.query(By.css('nav.tabs button'));
      expect(tab).not.toBeNull();
      expect(tab.nativeElement.textContent).toContain(ANALYSIS_TYPE_LABELS['en']['Proofread']); // 'Proofread'
      expect(tab.nativeElement.textContent).not.toContain(ANALYSIS_TYPE_LABELS['he']['Proofread']); // 'הגהה'
    });
  });

  /** As on the run tab: model identity is internal IP and no history heading may render it. */
  describe('history headings never expose model identity', () => {
    ['Ollama:gemma4:12b', 'gemma4:12b', 'chunked', 'stream'].forEach(model => {
      it(`renders no model parenthetical when the current item carries "${model}"`, () => {
        component.bookLanguage = 'he';
        // Cast through any: `modelName` is deliberately gone from AnalysisResultDto.
        component.history = [
          { id: 'r1', type: 'Proofread', analysisType: 'Proofread', resultText: 'x', modelName: model } as any,
        ];
        component.ngOnChanges({ history: {} as any });
        fixture.detectChanges();

        const heading = fixture.nativeElement.querySelector('h4') as HTMLElement;
        expect(heading).not.toBeNull();
        expect(heading.textContent).toContain('הגהה');
        expect(heading.textContent).not.toContain(model);
        expect(heading.textContent).not.toContain('(');
      });
    });

    it('exposes no visibleModelName helper (the parenthetical has no source left)', () => {
      expect((component as any).visibleModelName).toBeUndefined();
    });
  });

  // `characterRegisterStale` is the server's informational signal, computed at read time and reaching the
  // client only on a read-back route (getHistory / getByJob), which is what feeds this tab. It says the
  // register changed after the result was produced; it must never assert the result is wrong, and
  // nothing re-runs.
  describe('c06: character-register staleness marker', () => {
    const MARKER = '[data-testid="history-register-stale"]';

    function makeResult(overrides: Partial<AnalysisResultDto> = {}): AnalysisResultDto {
      return {
        id: 'r-stale',
        chapterId: 'chap-1',
        jobId: null,
        type: 'Proofread',
        analysisType: 'Proofread',
        resultText: 'a past proofread',
        createdAt: new Date().toISOString(),
        scope: 'Chapter',
        structuredResult: null,
        sceneId: null,
        bookId: 'book-1',
        language: 'he',
        status: 'Active',
        proofreadNoChangesHint: false,
        suggestions: [],
        ...overrides,
      };
    }

    it('renders NOTHING when the server did not flag the result (control)', () => {
      component.bookLanguage = 'he';
      loadResult(makeResult({ characterRegisterStale: false }));

      expect(fixture.debugElement.query(By.css(MARKER))).toBeNull();
    });

    it('renders NOTHING when the field is absent entirely (a pre-flag result / a synthetic run)', () => {
      component.bookLanguage = 'he';
      loadResult(makeResult());

      expect(fixture.debugElement.query(By.css(MARKER))).toBeNull();
    });

    it('renders the Hebrew note when flagged on a Hebrew book (bookLanguage default)', () => {
      component.bookLanguage = null;
      loadResult(makeResult({ characterRegisterStale: true }));

      const marker = fixture.debugElement.query(By.css(MARKER));
      expect(marker).not.toBeNull();
      const text = (marker.nativeElement.textContent || '').trim();
      expect(text).toBe(component.histLabel('characterRegisterStale'));
      // Book language drives the copy, so a Hebrew book must not see the English sentence.
      expect(text).toContain('מאגר הדמויות');
      expect(text).not.toContain('character register');
    });

    it('renders the English note when the BOOK language is English (he/en parity, book-scoped)', () => {
      component.bookLanguage = 'en';
      loadResult(makeResult({ characterRegisterStale: true, language: 'en' }));

      const marker = fixture.debugElement.query(By.css(MARKER));
      expect(marker).not.toBeNull();
      const text = (marker.nativeElement.textContent || '').trim();
      expect(text).toContain('character register changed after this analysis ran');
      expect(text).not.toContain('מאגר הדמויות');
    });

    it('is TYPE-AGNOSTIC in the template: the server owns the type gate, the client does not re-copy it', () => {
      // A Synopsis result also reads the register server-side. If the template re-gated on
      // analysisType it would become another hand-maintained copy of the register-reading type set,
      // so the marker must follow the flag alone.
      component.bookLanguage = 'en';
      loadResult(makeResult({ analysisType: 'Synopsis', type: 'Synopsis', characterRegisterStale: true }));

      expect(fixture.debugElement.query(By.css(MARKER))).not.toBeNull();
    });

    it('sets no dir attribute, matching every other chrome string on this surface', () => {
      component.bookLanguage = 'he';
      loadResult(makeResult({ characterRegisterStale: true }));

      const marker = fixture.debugElement.query(By.css(MARKER));
      expect(marker.nativeElement.getAttribute('dir')).toBeNull();
    });

    it('is INFORMATIONAL in both languages: never asserts the result is wrong, and carries no em-dash', () => {
      const he = ((): string => { component.bookLanguage = 'he'; return component.histLabel('characterRegisterStale'); })();
      const en = ((): string => { component.bookLanguage = 'en'; return component.histLabel('characterRegisterStale'); })();

      // Parity: the key resolves in BOTH maps (histLabel echoes the key back when a map misses it).
      expect(he).not.toBe('characterRegisterStale');
      expect(en).not.toBe('characterRegisterStale');
      expect(he).not.toBe(en);

      // No verdict language: the flag reports a timeline fact, and nothing re-runs because of it.
      for (const word of ['wrong', 'invalid', 'incorrect', 'unreliable', 're-run', 'rerun', 'שגוי', 'לא נכון']) {
        expect(he.toLowerCase()).not.toContain(word);
        expect(en.toLowerCase()).not.toContain(word);
      }
      // Standing convention: no em-dash in any user-facing string.
      expect(he).not.toContain('—');
      expect(en).not.toContain('—');
    });
  });

  describe('ktiv-mode staleness marker', () => {
    const MARKER = '[data-testid="history-ktiv-stale"]';

    function makeResult(overrides: Partial<AnalysisResultDto> = {}): AnalysisResultDto {
      return {
        id: 'r-ktiv',
        chapterId: 'chap-1',
        jobId: null,
        type: 'Proofread',
        analysisType: 'Proofread',
        resultText: 'a past proofread',
        createdAt: new Date().toISOString(),
        scope: 'Chapter',
        structuredResult: null,
        sceneId: null,
        bookId: 'book-1',
        language: 'he',
        status: 'Active',
        proofreadNoChangesHint: false,
        suggestions: [],
        ...overrides,
      };
    }

    it('shows the Hebrew note on a stale Proofread result in a Hebrew book', () => {
      component.bookLanguage = 'he';
      loadResult(makeResult({ ktivModeStale: true }));
      const el = fixture.debugElement.query(By.css(MARKER));
      expect(el).not.toBeNull();
      expect((el.nativeElement.textContent || '').trim()).toBe(runString('he', 'ktivModeMismatchNote'));
    });

    it('shows the English note on a stale Hebrew Proofread result under English chrome, with no own direction', () => {
      component.bookLanguage = 'en';
      loadResult(makeResult({ ktivModeStale: true, language: 'he' }));
      const el = fixture.debugElement.query(By.css(MARKER));
      expect(el).not.toBeNull();
      expect((el.nativeElement.textContent || '').trim()).toBe(runString('en', 'ktivModeMismatchNote'));
      expect(el.nativeElement.getAttribute('dir')).not.toBe('rtl');
    });

    it('shows nothing when the Proofread result is not stale or the flag is absent', () => {
      component.bookLanguage = 'he';
      loadResult(makeResult({ ktivModeStale: false }));
      expect(fixture.debugElement.query(By.css(MARKER))).toBeNull();
      loadResult(makeResult());
      expect(fixture.debugElement.query(By.css(MARKER))).toBeNull();
    });

    it('shows nothing on a non-Proofread result even when the flag is true', () => {
      component.bookLanguage = 'he';
      loadResult(makeResult({ analysisType: 'Synopsis', type: 'Synopsis', ktivModeStale: true }));
      expect(fixture.debugElement.query(By.css(MARKER))).toBeNull();
    });
  });
});

/**
 * The Custom free-form pass is retired from the product, but the API keeps `AnalysisType.Custom` and
 * every persisted row that carries it, so the History tab must keep rendering those results. Two ways
 * that could break silently, both pinned here:
 *
 *  1. The filter chip. Chips render from the `analysisTypes` INPUT. The constant is split
 *     (`ANALYSIS_TYPES` for the chips, `STARTABLE_ANALYSIS_TYPES` for the picker) so retiring the pass
 *     from the picker does not take its chip with it; the panel's own spec pins which surface gets which.
 *
 *  2. The label. `analysisTypeLabel` is `map[value] ?? value`, so deleting the `Custom` entry from
 *     `ANALYSIS_TYPE_LABELS` would fail nothing and silently render the raw ASCII wire value "Custom"
 *     inside a Hebrew right-to-left surface. These assert the RENDERED text in both languages.
 */
describe('AnalysisHistoryTabComponent - a retired pass stays readable (w7)', () => {
  let component: AnalysisHistoryTabComponent;
  let fixture: ComponentFixture<AnalysisHistoryTabComponent>;

  /** A Custom result of the kind already sitting in authors' databases. */
  function customResult(): AnalysisResultDto {
    return {
      id: 'r-custom',
      chapterId: 'chap-1',
      jobId: null,
      type: 'Custom',
      analysisType: 'Custom',
      resultText: 'מה שביקשתי מהמעבר המותאם',
      createdAt: new Date().toISOString(),
      scope: 'Chapter',
      structuredResult: null,
      sceneId: null,
      bookId: 'book-1',
      language: 'he',
      status: 'Active',
      proofreadNoChangesHint: false,
      suggestions: [],
    };
  }

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AnalysisHistoryTabComponent],
      providers: [{ provide: FeedbackService, useValue: {} }, LineEditParserService, SuggestionKeyService],
    }).compileComponents();

    fixture = TestBed.createComponent(AnalysisHistoryTabComponent);
    component = fixture.componentInstance;
    component.history = [customResult()];
    // The panel binds the FULL vocabulary to this input, which is the contract this suite rests on.
    component.analysisTypes = ANALYSIS_TYPES;
  });

  it('renders a historical Custom result under its HEBREW label, not the raw wire value', () => {
    component.bookLanguage = 'he';
    fixture.detectChanges();

    const heading = fixture.debugElement.query(By.css('.result-view h4'));
    expect(heading).withContext('the result itself must still render').toBeTruthy();
    expect(heading.nativeElement.textContent.trim()).toBe('מותאם');
    expect(heading.nativeElement.textContent)
      .withContext('a missing label-map entry falls through to the ASCII wire value')
      .not.toContain('Custom');
  });

  it('renders a historical Custom result under its ENGLISH label for an English book', () => {
    component.bookLanguage = 'en';
    fixture.detectChanges();

    const heading = fixture.debugElement.query(By.css('.result-view h4'));
    expect(heading.nativeElement.textContent.trim()).toBe('Custom');
  });

  it('still offers a Custom FILTER CHIP, so the results are findable without scrolling All', () => {
    component.bookLanguage = 'he';
    fixture.detectChanges();

    const chips = fixture.debugElement
      .queryAll(By.css('.history-filter button'))
      .map(b => b.nativeElement.textContent.trim());

    expect(chips).withContext('the retired pass keeps its history filter chip').toContain('מותאם');
  });

  it('filters to Custom when its chip is clicked, emitting the WIRE value', () => {
    component.bookLanguage = 'he';
    fixture.detectChanges();

    const emitted: (string | null)[] = [];
    component.historyFilterChange.subscribe(v => emitted.push(v));

    const chip = fixture.debugElement
      .queryAll(By.css('.history-filter button'))
      .find(b => b.nativeElement.textContent.trim() === 'מותאם');
    expect(chip).withContext('precondition: the chip is on screen').toBeTruthy();
    chip!.nativeElement.click();

    expect(emitted)
      .withContext('the chip must emit the wire value the API filters by, not the display label')
      .toEqual(['Custom']);
  });
});

describe('AnalysisHistoryTabComponent - c04 LineEdit structuredResult fallback', () => {
  it('drops whitespace-only chips with the shared predicate, like the server-row path', async () => {
    await TestBed.configureTestingModule({
      imports: [AnalysisHistoryTabComponent],
      providers: [{ provide: FeedbackService, useValue: {} }, LineEditParserService, SuggestionKeyService],
    }).compileComponents();
    const component = TestBed.createComponent(AnalysisHistoryTabComponent).componentInstance;

    // No stored rows, so the history list is read from the model's chips, which no filter had seen.
    const result = makeLiteraryResult(
      JSON.stringify({
        suggestions: [
          { original: 'old text', suggested: ' old text ', reason: 'spacing', category: 'style' },
          { original: 'same', suggested: 'same', reason: 'noop', category: 'style' },
          { original: 'the document', suggested: 'the manuscript', reason: 'clarity', category: 'clarity' },
        ],
        overallFeedback: '',
      }),
      { id: 'r-le', type: 'LineEdit', analysisType: 'LineEdit' },
    );

    expect(component.lineEditSuggestionsWithStatus(result).map(i => i.suggestion.original))
      .withContext('only the edit a reader can see is listed')
      .toEqual(['the document']);
  });
});
