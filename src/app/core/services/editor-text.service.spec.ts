import { TestBed } from '@angular/core/testing';
import { EditorTextService } from './editor-text.service';

describe('EditorTextService', () => {
  let service: EditorTextService;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(EditorTextService);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });

  describe('getTextFromSfdt', () => {
    it('extracts text from standard-key SFDT', () => {
      const sfdt = JSON.stringify({
        sections: [{
          blocks: [
            { inlines: [{ text: 'First ' }, { text: 'paragraph' }] },
            { inlines: [{ text: 'Second paragraph' }] }
          ]
        }]
      });
      expect(service.getTextFromSfdt(sfdt)).toBe('First paragraph\nSecond paragraph');
    });

    it('extracts text from optimized-key SFDT (v32)', () => {
      const sfdt = JSON.stringify({
        sec: [{
          b: [{ i: [{ tlp: 'שלום עולם' }] }]
        }]
      });
      expect(service.getTextFromSfdt(sfdt)).toBe('שלום עולם');
    });

    it('returns empty string on invalid JSON', () => {
      expect(service.getTextFromSfdt('{invalid')).toBe('');
    });

    it('skips non-text inlines (e.g. bookmarks)', () => {
      const sfdt = JSON.stringify({
        sections: [{
          blocks: [{
            inlines: [
              { text: 'before' },
              { bookmarkType: 0, name: 'bk1' },
              { text: 'after' }
            ]
          }]
        }]
      });
      expect(service.getTextFromSfdt(sfdt)).toBe('beforeafter');
    });
  });

  describe('refreshDocumentPlainText', () => {
    const sfdtOf = (text: string) => JSON.stringify({ sections: [{ blocks: [{ inlines: text ? [{ text }] : [] }] }] });
    const editorWith = (serialize: () => string, selection?: object) =>
      ({ documentEditor: { serialize, selection } }) as unknown as Parameters<EditorTextService['refreshDocumentPlainText']>[0];
    const selectionOf = (text: string) => ({ startOffset: '0', endOffset: '0', selectAll: () => {}, select: () => {}, text });
    const unreadable = { get startOffset(): string { throw new Error('busy'); } };
    const fails = () => { throw new Error('cannot serialize'); };

    it('tells an empty document from text it could not read', () => {
      expect(service.refreshDocumentPlainText(editorWith(() => sfdtOf('one\ntwo')), 'c')).toBe('one two');
      expect(service.refreshDocumentPlainText(editorWith(() => sfdtOf(''), selectionOf('')), 'c')).toBe('');
      expect(service.refreshDocumentPlainText(editorWith(fails, selectionOf('one')), 'c')).toBe('one');
      expect(service.refreshDocumentPlainText(editorWith(() => sfdtOf('')), 'c')).toBeNull();
      expect(service.refreshDocumentPlainText(editorWith(fails, unreadable), 'c')).toBeNull();
      expect(service.refreshDocumentPlainText(undefined, 'c')).toBeNull();
      expect(service.refreshDocumentPlainText(editorWith(() => sfdtOf('one')), null)).toBeNull();
    });
  });

  describe('getPlainTextFromEditor', () => {
    it('returns empty string when editor is undefined', () => {
      expect(service.getPlainTextFromEditor(undefined)).toBe('');
    });
  });
});
