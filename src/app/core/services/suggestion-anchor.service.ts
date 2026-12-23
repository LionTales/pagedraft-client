import { Injectable } from '@angular/core';
import DiffMatchPatch from 'diff-match-patch';
import { AnalysisSuggestion } from '../models/analysis';
import { normalizeTextForAnalysis } from '../utils/normalize-text-for-analysis';

export type RelocatedSuggestion = AnalysisSuggestion & {
  relocatedStart: number;
  relocatedEnd: number;
  stale: boolean;
};

/** One replacement in a text: `[start, end)` of the text before it, and what stands there after it. */
export interface TextEdit {
  start: number;
  end: number;
  replacement: string;
}

/** One changed stretch of a text: `[start, end)` of the text before it, and the length that stands there after it. */
interface Change {
  start: number;
  end: number;
  added: number;
}

const CONTEXT_WINDOW = 60;

@Injectable({ providedIn: 'root' })
export class SuggestionAnchorService {

  relocateAll(suggestions: AnalysisSuggestion[], currentText: string): RelocatedSuggestion[] {
    return suggestions.map(s => this.relocateOne(s, currentText));
  }

  relocateOne(suggestion: AnalysisSuggestion, currentText: string): RelocatedSuggestion {
    const needle = normalizeTextForAnalysis(suggestion.original);
    if (!needle) {
      return { ...suggestion, relocatedStart: suggestion.startOffset ?? 0, relocatedEnd: suggestion.endOffset ?? 0, stale: true };
    }

    const start = suggestion.startOffset ?? 0;
    const end = suggestion.endOffset ?? start + needle.length;

    if (currentText.slice(start, end) === needle) {
      return { ...suggestion, relocatedStart: start, relocatedEnd: end, stale: false };
    }

    const matches = this.findAllOccurrences(currentText, needle);

    if (matches.length === 1) {
      return { ...suggestion, relocatedStart: matches[0], relocatedEnd: matches[0] + needle.length, stale: false };
    }

    if (matches.length > 1 && (suggestion.contextBefore || suggestion.contextAfter)) {
      const best = this.pickBestMatch(matches, needle.length, currentText, suggestion);
      if (best != null) {
        return { ...suggestion, relocatedStart: best, relocatedEnd: best + needle.length, stale: false };
      }
      // Multiple occurrences exist but none match the provided context; treat as
      // stale instead of anchoring to an arbitrary occurrence.
      return { ...suggestion, relocatedStart: start, relocatedEnd: end, stale: true };
    }

    return { ...suggestion, relocatedStart: start, relocatedEnd: end, stale: true };
  }

  /**
   * Move, in place, every range by the length the changes before it added or removed. A range a change touched is
   * left as it is, for the relocation pass to judge.
   *
   * With `edit` given this is exact also for a phrase that occurs more than once. When the text holds other changes
   * as well (typing that landed with it), the edit is carried first and the others are inferred, provided they all
   * lie clear of the edit; if one does not, the edit did not land where it says, and every change is inferred.
   */
  carryAcrossEdit(suggestions: AnalysisSuggestion[], before: string, after: string, edit?: TextEdit | null): void {
    if (edit) {
      const editedEnd = edit.start + edit.replacement.length;
      const edited = before.slice(0, edit.start) + edit.replacement + before.slice(edit.end);
      const others = this.inferChanges(edited, after);
      if (others.every(c => c.end <= edit.start || c.start >= editedEnd)) {
        this.shift(suggestions, [{ start: edit.start, end: edit.end, added: edit.replacement.length }], edited);
        this.shift(suggestions, others, after);
        return;
      }
    }
    this.shift(suggestions, this.inferChanges(before, after), after);
  }

  private shift(suggestions: AnalysisSuggestion[], changes: Change[], after: string): void {
    for (const s of suggestions) {
      const { startOffset: start, endOffset: end } = s;
      if (start == null || end == null || changes.some(c => c.end > start && c.start < end)) continue;
      const delta = changes.filter(c => c.end <= start).reduce((sum, c) => sum + c.added - (c.end - c.start), 0);
      if (after.slice(start + delta, end + delta) !== normalizeTextForAnalysis(s.original)) continue;
      s.startOffset = start + delta;
      s.endOffset = end + delta;
    }
  }

  /**
   * The changes that turn `before` into `after`, in order. The shared end is matched before the shared start, so
   * words typed ahead of the same words count as typed before them.
   */
  private inferChanges(before: string, after: string): Change[] {
    const max = Math.min(before.length, after.length);
    let tail = 0;
    while (tail < max && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
    const differ = new DiffMatchPatch();
    const diffs = differ.diff_main(before.slice(0, before.length - tail), after.slice(0, after.length - tail));
    differ.diff_cleanupSemantic(diffs);

    const changes: Change[] = [];
    let at = 0;
    let open: Change | null = null;
    for (const [op, text] of diffs) {
      if (op === 0) {
        at += text.length;
        open = null;
        continue;
      }
      if (!open) changes.push(open = { start: at, end: at, added: 0 });
      if (op > 0) open.added += text.length;
      else open.end = at += text.length;
    }
    return changes;
  }

  private findAllOccurrences(text: string, needle: string): number[] {
    const positions: number[] = [];
    let idx = text.indexOf(needle);
    while (idx !== -1) {
      positions.push(idx);
      idx = text.indexOf(needle, idx + 1);
    }
    return positions;
  }

  private pickBestMatch(
    positions: number[],
    needleLen: number,
    currentText: string,
    suggestion: AnalysisSuggestion
  ): number | null {
    let bestPos = positions[0];
    let bestScore = -Infinity;

    for (const pos of positions) {
      let score = 0;

      if (suggestion.contextBefore) {
        const windowStart = Math.max(0, pos - CONTEXT_WINDOW);
        const before = currentText.slice(windowStart, pos);
        if (before.includes(suggestion.contextBefore)) {
          score += 2;
        }
      }

      if (suggestion.contextAfter) {
        const afterStart = pos + needleLen;
        const afterEnd = Math.min(currentText.length, afterStart + CONTEXT_WINDOW);
        const after = currentText.slice(afterStart, afterEnd);
        if (after.includes(suggestion.contextAfter)) {
          score += 2;
        }
      }

      if (score > bestScore) {
        bestScore = score;
        bestPos = pos;
      }
    }

    // If none of the occurrences matched any context (score never rose above 0),
    // treat the suggestion as ambiguous instead of anchoring it to an arbitrary
    // position. This is consistent with the behavior when there is no context
    // at all (multiple matches without context → stale).
    if (bestScore <= 0) {
      return null;
    }

    return bestPos;
  }
}
