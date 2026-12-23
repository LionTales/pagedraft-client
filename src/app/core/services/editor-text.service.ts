import { Injectable } from '@angular/core';
import { DocumentEditorContainerComponent } from '@syncfusion/ej2-angular-documenteditor';
import { getTextFromSfdt } from '../utils/sfdt-text';
import { normalizeTextForAnalysis } from '../utils/normalize-text-for-analysis';

@Injectable({
  providedIn: 'root'
})
export class EditorTextService {
  /**
   * Fallback: extract plain text via Syncfusion's selection API (works regardless of SFDT format).
   */
  getPlainTextFromEditor(docEditor?: DocumentEditorContainerComponent): string {
    return this.readSelectionText(docEditor) ?? '';
  }

  /** The whole document's text through the selection API; null when it could not be read. */
  private readSelectionText(docEditor?: DocumentEditorContainerComponent): string | null {
    const editor = docEditor?.documentEditor;
    if (!editor?.selection) return null;
    try {
      const startPos = editor.selection.startOffset;
      const endPos = editor.selection.endOffset;
      editor.selection.selectAll();
      const text = editor.selection.text || '';
      editor.selection.select(startPos, endPos);
      return text;
    } catch {
      return null;
    }
  }

  /**
   * Extract plain text from SFDT JSON (delegates to shared util).
   */
  getTextFromSfdt(sfdtString: string): string {
    return getTextFromSfdt(sfdtString);
  }

  /**
   * Compute current document plain text from the editor content (for analysis panel).
   * Call before run so diff uses latest text. Returns the normalized text, '' for a document that has none, or
   * null when the text could not be read. An SFDT that yields no text proves nothing (its format may be one the
   * walk does not know), so only the selection API can say that the document is empty.
   */
  refreshDocumentPlainText(
    docEditor: DocumentEditorContainerComponent | undefined,
    selectedChapterId: string | null
  ): string | null {
    if (!docEditor?.documentEditor || !selectedChapterId) return null;
    try {
      const sfdt = docEditor.documentEditor.serialize();
      const text = this.getTextFromSfdt(sfdt);
      if (text) {
        return normalizeTextForAnalysis(text);
      }
    } catch {
      // fall through to selection fallback
    }
    const fallback = this.readSelectionText(docEditor);
    return fallback === null ? null : normalizeTextForAnalysis(fallback);
  }
}

