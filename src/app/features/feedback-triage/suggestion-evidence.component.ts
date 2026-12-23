import { ChangeDetectionStrategy, Component, Input } from '@angular/core';

import { ChatChromeLang } from '../../core/i18n/chat-strings';
import { FeedbackStringKey, feedbackString, suggestionOutcomeLabel } from '../../core/i18n/feedback-strings';
import { proofreadCategoryLabel } from '../../core/i18n/proofread-category';
import { TextDirection, dominantDirection } from '../../core/i18n/text-direction';
import { ANALYSIS_TYPE_LABELS } from '../../core/models/analysis';
import { FeedbackSuggestionEvidenceDto } from '../../core/models/feedback';
import { ownValue } from '../../core/utils/own-value';

/**
 * The suggestion a vote is about, as the triage detail reads it: what it is, its edit class and rule, and its
 * text. Manuscript text, so the triage view's privacy rule holds here: nothing on it exports or copies.
 */
@Component({
  selector: 'app-suggestion-evidence',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ul class="se-facts">
      <li><span class="se-key">{{ label('suggestionType') }}:</span>&ngsp;<span data-testid="se-type">{{ typeLabel }}</span></li>
      @if (suggestion.chapterTitle) {
        <li><span class="se-key">{{ label('suggestionChapter') }}:</span>&ngsp;<bdi>{{ suggestion.chapterTitle }}</bdi></li>
      }
      @if (suggestion.editClass; as code) {
        <li>
          <span class="se-key">{{ label('suggestionClass') }}:</span>&ngsp;
          <span data-testid="se-class">{{ codeLabel(code) }} <code>{{ code }}</code></span>
          @if (suggestion.classifiedLate) {
            &ngsp;<span class="se-aside" data-testid="se-class-late">({{ label('suggestionClassLate') }})</span>
          }
        </li>
        <li>
          <span class="se-key">{{ label('suggestionRule') }}:</span>&ngsp;
          @if (suggestion.ruleId; as rule) {
            <span data-testid="se-rule">{{ codeLabel(rule) }} <code>{{ rule }}</code></span>
          } @else {
            <span data-testid="se-rule">{{ label('suggestionRuleNone') }}</span>
          }
        </li>
      } @else if (suggestion.category) {
        <li>
          <span class="se-key">{{ label('suggestionCategory') }}:</span>&ngsp;
          <bdi data-testid="se-category">{{ suggestion.category }}</bdi>
        </li>
      }
      <li><span class="se-key">{{ label('suggestionOutcome') }}:</span>&ngsp;<span data-testid="se-outcome">{{ outcomeLabel }}</span></li>
    </ul>

    <h3 class="se-title">{{ label('suggestionOriginal') }}</h3>
    <p class="se-text se-text--original" data-testid="se-original" [attr.dir]="textDir">{{ suggestion.originalText || label('suggestionEmptyText') }}</p>
    <h3 class="se-title">{{ label('suggestionSuggested') }}</h3>
    <p class="se-text se-text--suggested" data-testid="se-suggested" [attr.dir]="textDir">{{ suggestion.suggestedText || label('suggestionEmptyText') }}</p>

    @if (suggestion.contextBefore || suggestion.contextAfter) {
      <h3 class="se-title">{{ label('suggestionInContext') }}</h3>
      <p class="se-text" data-testid="se-context" [attr.dir]="textDir">{{ suggestion.contextBefore }}<mark>{{ suggestion.originalText }}</mark>{{ suggestion.contextAfter }}</p>
    }
    @if (suggestion.reason) {
      <h3 class="se-title">{{ label('suggestionReason') }}</h3>
      <p class="se-text" data-testid="se-reason" dir="auto">{{ suggestion.reason }}</p>
    }
  `,
  styles: [`
    .se-facts { list-style: none; margin: 0; padding: 0; overflow-wrap: anywhere; }
    .se-key, .se-aside, .se-title { color: var(--pd-text-secondary); font-size: var(--pd-text-caption); }
    .se-title { margin: var(--pd-space-4) 0 var(--pd-space-2); }
    .se-text {
      margin: 0;
      padding: var(--pd-space-2) var(--pd-space-3);
      border-radius: var(--pd-radius-sm);
      background: var(--pd-surface-sunken);
      font-family: var(--pd-font-reading);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .se-text--original { background: var(--pd-cut-bg); }
    .se-text--suggested { background: var(--pd-keep-bg); }
  `],
})
export class SuggestionEvidenceComponent {
  @Input({ required: true }) suggestion!: FeedbackSuggestionEvidenceDto;
  @Input() lang: ChatChromeLang = 'he';

  label(key: FeedbackStringKey): string {
    return feedbackString(this.lang, key);
  }

  /** A code in words; the raw code stands beside it in the template, since that is what a gold row names. */
  codeLabel(code: string): string {
    return proofreadCategoryLabel(this.lang, code) ?? '';
  }

  get typeLabel(): string {
    return ownValue(ANALYSIS_TYPE_LABELS[this.lang], this.suggestion.analysisType) ?? this.suggestion.analysisType;
  }

  get outcomeLabel(): string {
    return suggestionOutcomeLabel(this.lang, this.suggestion.outcome);
  }

  /** The text's own direction, by the script most of the sentence is in; an edit can be a lone comma. */
  get textDir(): TextDirection {
    const { contextBefore, originalText, contextAfter, suggestedText } = this.suggestion;
    return dominantDirection([contextBefore, originalText, contextAfter, suggestedText].join(' '))
      ?? (this.lang === 'he' ? 'rtl' : 'ltr');
  }
}
