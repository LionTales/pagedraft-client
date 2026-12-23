import { TestBed } from '@angular/core/testing';
import { SuggestionAnchorService } from './suggestion-anchor.service';
import { AnalysisSuggestion } from '../models/analysis';

describe('SuggestionAnchorService', () => {
  let service: SuggestionAnchorService;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(SuggestionAnchorService);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });

  function makeSuggestion(overrides: Partial<AnalysisSuggestion> & { original: string; suggested: string }): AnalysisSuggestion {
    const { original, suggested, ...rest } = overrides;
    return {
      id: 's-1',
      original,
      suggested,
      startOffset: 0,
      endOffset: original.length,
      ...rest,
    };
  }

  describe('relocateOne', () => {
    it('fast path — offset still valid, returns same offsets, stale = false', () => {
      const text = 'The quick brown fox';
      const suggestion = makeSuggestion({
        original: 'quick',
        suggested: 'fast',
        startOffset: 4,
        endOffset: 9,
      });
      const result = service.relocateOne(suggestion, text);
      expect(result.relocatedStart).toBe(4);
      expect(result.relocatedEnd).toBe(9);
      expect(result.stale).toBeFalse();
    });

    it('text inserted before suggestion — original offset wrong, but originalText found at new position, stale = false', () => {
      const text = 'The very quick brown fox';
      const suggestion = makeSuggestion({
        original: 'quick',
        suggested: 'fast',
        startOffset: 4,
        endOffset: 9,
      });
      const result = service.relocateOne(suggestion, text);
      expect(result.relocatedStart).toBe(9);
      expect(result.relocatedEnd).toBe(14);
      expect(result.stale).toBeFalse();
    });

    it('text deleted before suggestion — shifted backward', () => {
      const text = 'quick brown fox';
      const suggestion = makeSuggestion({
        original: 'quick',
        suggested: 'fast',
        startOffset: 4,
        endOffset: 9,
      });
      const result = service.relocateOne(suggestion, text);
      expect(result.relocatedStart).toBe(0);
      expect(result.relocatedEnd).toBe(5);
      expect(result.stale).toBeFalse();
    });

    it('original text no longer in document — stale = true', () => {
      const text = 'The fast brown fox';
      const suggestion = makeSuggestion({
        original: 'quick',
        suggested: 'fast',
        startOffset: 4,
        endOffset: 9,
      });
      const result = service.relocateOne(suggestion, text);
      expect(result.stale).toBeTrue();
      expect(result.relocatedStart).toBe(4);
      expect(result.relocatedEnd).toBe(9);
    });

    it('duplicate text with different context — picks the correct occurrence using contextBefore/contextAfter', () => {
      const text = 'Hello world. Hello moon.';
      const suggestion = makeSuggestion({
        original: 'Hello',
        suggested: 'Hi',
        startOffset: 0,
        endOffset: 5,
        contextBefore: '',
        contextAfter: ' world',
      });
      const result = service.relocateOne(suggestion, text);
      expect(result.relocatedStart).toBe(0);
      expect(result.relocatedEnd).toBe(5);
      expect(result.stale).toBeFalse();
    });

    it('duplicate text — picks second occurrence when contextAfter matches', () => {
      const text = 'Hello world. Hello moon.';
      const suggestion = makeSuggestion({
        original: 'Hello',
        suggested: 'Hi',
        startOffset: 13,
        endOffset: 18,
        contextBefore: '. ',
        contextAfter: ' moon',
      });
      const result = service.relocateOne(suggestion, text);
      expect(result.relocatedStart).toBe(13);
      expect(result.relocatedEnd).toBe(18);
      expect(result.stale).toBeFalse();
    });

    it('suggestion at start of document (no contextBefore) — still locatable', () => {
      const text = 'Start of the document';
      const suggestion = makeSuggestion({
        original: 'Start',
        suggested: 'Begin',
        startOffset: 0,
        endOffset: 5,
        contextBefore: undefined,
        contextAfter: ' of',
      });
      const result = service.relocateOne(suggestion, text);
      expect(result.relocatedStart).toBe(0);
      expect(result.relocatedEnd).toBe(5);
      expect(result.stale).toBeFalse();
    });

    it('suggestion at end of document (no contextAfter) — still locatable', () => {
      const text = 'End of the document';
      const suggestion = makeSuggestion({
        original: 'document',
        suggested: 'file',
        startOffset: 11,
        endOffset: 19,
        contextBefore: 'the ',
        contextAfter: undefined,
      });
      const result = service.relocateOne(suggestion, text);
      expect(result.relocatedStart).toBe(11);
      expect(result.relocatedEnd).toBe(19);
      expect(result.stale).toBeFalse();
    });

    it('empty document — stale = true', () => {
      const suggestion = makeSuggestion({
        original: 'word',
        suggested: 'term',
        startOffset: 0,
        endOffset: 4,
      });
      const result = service.relocateOne(suggestion, '');
      expect(result.stale).toBeTrue();
    });
  });

  describe('relocateAll', () => {
    it('relocates multiple suggestions and returns array of RelocatedSuggestion', () => {
      const text = 'One two three';
      const suggestions: AnalysisSuggestion[] = [
        makeSuggestion({ original: 'One', suggested: '1', startOffset: 0, endOffset: 3 }),
        makeSuggestion({ original: 'two', suggested: '2', startOffset: 4, endOffset: 7 }),
      ];
      const results = service.relocateAll(suggestions, text);
      expect(results.length).toBe(2);
      expect(results[0].relocatedStart).toBe(0);
      expect(results[0].relocatedEnd).toBe(3);
      expect(results[0].stale).toBeFalse();
      expect(results[1].relocatedStart).toBe(4);
      expect(results[1].relocatedEnd).toBe(7);
      expect(results[1].stale).toBeFalse();
    });

    it('marks missing suggestion as stale in batch', () => {
      const text = 'Only one word here';
      const suggestions: AnalysisSuggestion[] = [
        makeSuggestion({ original: 'Only', suggested: 'Just', startOffset: 0, endOffset: 4 }),
        makeSuggestion({ original: 'missing', suggested: 'gone', startOffset: 5, endOffset: 12 }),
      ];
      const results = service.relocateAll(suggestions, text);
      expect(results[0].stale).toBeFalse();
      expect(results[1].stale).toBeTrue();
    });
  });

  it('carryAcrossEdit moves only the ranges after the edit whose own words are where the edit put them', () => {
    const at = (original: string, startOffset?: number) =>
      ({ original, suggested: '', startOffset, endOffset: startOffset == null ? undefined : startOffset + original.length });
    const before = 'no one no two no';
    const list = [at('no', 0), at('one', 3), at('no', 7), at('no', 14), at('two', 9), at('two')];

    service.carryAcrossEdit(list, before, 'no no six no two no');

    // The edit replaced `one`; the fifth range did not cover its words before the edit either.
    expect(list.map(s => s.startOffset)).toEqual([0, 3, 10, 17, 9, undefined]);
    expect(list[2].endOffset).toBe(12);
  });

  describe('carryAcrossEdit with the edit known', () => {
    const at = (original: string, startOffset: number) =>
      ({ original, suggested: '', startOffset, endOffset: startOffset + original.length });
    const starts = (list: AnalysisSuggestion[]) => list.map(s => s.startOffset);

    it('leaves a repeated phrase before the edit and shifts one after it, when the new words repeat the old', () => {
      const list = [at('cat', 0), at('cat', 8), at('dog', 12)];
      service.carryAcrossEdit(list, 'cat dog cat dog', 'cat cat dog cat dog', { start: 4, end: 7, replacement: 'cat dog' });
      expect(starts(list)).toEqual([0, 12, 16]);
    });

    it('leaves a range the edit touched, and shifts one that starts where the edit ends', () => {
      const list = [at('b c', 2), at('c', 4)];
      service.carryAcrossEdit(list, 'a b c c', 'a xx c c', { start: 2, end: 4, replacement: 'xx ' });
      expect(starts(list)).toEqual([2, 5]);
    });

    it('carries the edit and other typing in the same text, on either side of it', () => {
      const edit = { start: 4, end: 7, replacement: 'three' };
      for (const [after, expected] of [
        ['one three one six typed', [10, 14]],
        ['typed one three one six', [16, 20]],
        ['one three one, six', [10, 15]],
      ] as const) {
        const list = [at('one', 8), at('six', 12)];
        service.carryAcrossEdit(list, 'one two one six', after, edit);
        expect(starts(list)).withContext(after).toEqual([...expected]);
      }
    });

    it('carries the edit and typing on both sides of it, for repeated words too', () => {
      const list = [at('cat', 0), at('cat', 8), at('dog', 12)];
      service.carryAcrossEdit(list, 'cat dog cat dog', 'x cat cat dog cat dog z', { start: 4, end: 7, replacement: 'cat dog' });
      expect(starts(list)).toEqual([2, 14, 18]);
    });

    it('moves a range between two typed places when no edit is given', () => {
      const list = [at('cat', 0), at('dog', 4), at('cat', 8), at('dog', 12)];
      service.carryAcrossEdit(list, 'cat dog cat dog', 'x cat dog cat dog z');
      expect(starts(list)).toEqual([2, 6, 10, 14]);
    });

    it('infers the whole change when the given edit did not land where it says', () => {
      const list = [at('one', 4), at('six', 12)];
      service.carryAcrossEdit(list, 'two one two six', 'three one two six', { start: 8, end: 11, replacement: 'three' });
      expect(starts(list)).toEqual([6, 14]);
    });
  });
});
