import { CommonModule } from '@angular/common';
import { Component, Input, OnChanges, SimpleChanges } from '@angular/core';
import { AnalysisResultDto, isConsistencySuggestion } from '../../core/models/analysis';
import { LinguisticAnalysis } from '../../core/models/language-engine';

/** Row shown for a single style deviation (scene metric vs chapter baseline). */
export interface LinguisticDeviationRow {
  /** Localized, human-readable metric name (falls back to the raw key). */
  metricLabel: string;
  sceneValue: number;
  chapterBaseline: number;
  note: string;
  /** Friendly plain-language comparison phrase, e.g. "slightly above the chapter's usual". */
  comparison: string;
}

/** A single computed linguistic metric shown as a label + formatted value. */
export interface LinguisticMetricRow {
  /** Localized, human-readable metric name (falls back to the raw key). */
  label: string;
  /** Pre-formatted display value (number formatted, percentage, or a localized descriptor). */
  value: string;
}

/** Localized strings + parsed fields for the linguistic view of a result. */
export interface LinguisticViewModel {
  /** Optional model-provided overview sentence(s). Empty string when absent. */
  summary: string;
  /**
   * Computed syntax/morphology/style metrics + grammaticality, flattened to labelled rows. These are the
   * substantive numbers the model produces on EVERY successful run (sentence/word counts, lexical density,
   * readability, formality, grammaticality) - shown so an analyzed chapter never reads as "nothing happened"
   * even when it has no baseline deviations and no consistency issues. Empty only when the JSON carried no
   * recognizable metric fields.
   */
  metrics: LinguisticMetricRow[];
  /** Localized title for the metrics section. */
  metricsTitle: string;
  deviations: LinguisticDeviationRow[];
  /**
   * Reference-aware deviations section title. Scene-scope results compare each metric against the
   * chapter, so the title reads "...from chapter"; chapter-scope results compare against the book,
   * so it reads "...from book". Threaded through the view model (not read flat off the label map)
   * so the header matches the per-row reference and never contradicts the row wording.
   */
  deviationsTitle: string;
  /** Localized section labels (he default, en when result language is English). */
  labels: {
    noDeviations: string;
    /** Muted empty-state shown when the run parsed but produced zero consistency issues. */
    noConsistencyIssues: string;
    /** Muted message shown when consistency issues were detected in JSON but could not be anchored. */
    consistencyUndetectable: string;
    /** Short "vs" separator used in the muted raw-number suffix, e.g. he "לעומת" / en "vs". */
    rawVs: string;
    /** Graceful fallback / raw-toggle strings. */
    couldNotParse: string;
    showRaw: string;
    hideRaw: string;
    noStructuredNote: string;
  };
  /** 'rtl' for Hebrew (default), 'ltr' for English results. */
  dir: 'rtl' | 'ltr';
  /** True when structuredResult was missing or JSON.parse threw - render fallback instead of blocks. */
  parseFailed: boolean;
  /**
   * True when parse succeeded but there is NO structured content of any kind: no summary, no
   * deviations, no anchored consistency cards, AND no consistencyIssues in the parsed JSON. Stays
   * false when the JSON carried consistencyIssues that anchoring dropped (that case drives
   * consistencyUndetectable instead), so the "no structured content" note never renders alongside -
   * and contradicts - the undetectable-consistency message.
   */
  emptyStructured: boolean;
  /**
   * True when the run parsed successfully (NOT parseFailed) and produced zero consistency suggestion
   * cards. Drives the explicit "no consistency issues found" empty-state so a successfully-analyzed
   * but issue-free chapter does not look broken/blank where the consistency cards would appear.
   * Mutually exclusive with consistencyUndetectable.
   */
  noConsistencyIssues: boolean;
  /**
   * True when the run parsed successfully (NOT parseFailed), produced zero anchored consistency
   * suggestion cards, BUT the parsed structuredResult contained a non-empty consistencyIssues array.
   * Indicates the model DID detect issues but anchoring failed to locate them in the text.
   * Mutually exclusive with noConsistencyIssues.
   */
  consistencyUndetectable: boolean;
}

/**
 * Shared structured view for a LinguisticAnalysis result. Used by BOTH the Run tab and the History
 * tab so the run never shows the raw model JSON blob. Renders style deviations
 * when the structuredResult parses, and a graceful "could not parse" fallback with an opt-in raw
 * toggle otherwise. Renders NOTHING for non-LinguisticAnalysis results.
 *
 * Conventions follow SuggestionCardComponent: inline template + styles, standalone, CommonModule.
 */
@Component({
  selector: 'app-linguistic-result',
  standalone: true,
  imports: [CommonModule],
  template: `
    <section
      *ngIf="view as ling"
      class="linguistic-view"
      [attr.dir]="ling.dir"
      data-testid="linguistic-view">
      <!-- Graceful fallback: structuredResult missing or unparseable -->
      <ng-container *ngIf="ling.parseFailed; else structured">
        <p class="muted" data-testid="linguistic-parse-error">{{ ling.labels.couldNotParse }}</p>
        <ng-container *ngTemplateOutlet="rawToggle"></ng-container>
      </ng-container>

      <!-- Parsed structured view -->
      <ng-template #structured>
        <p class="linguistic-summary" data-testid="linguistic-summary" *ngIf="ling.summary">{{ ling.summary }}</p>

        <!-- Computed metrics (always present on a successful run) so the chapter reads as analyzed even
             with no baseline deviations / no consistency issues. -->
        <div class="linguistic-block" data-testid="linguistic-metrics" *ngIf="ling.metrics.length">
          <h4 class="linguistic-block-title">{{ ling.metricsTitle }}</h4>
          <ul class="metric-list">
            <li class="metric-row" *ngFor="let m of ling.metrics" data-testid="metric-row">
              <span class="metric-label">{{ m.label }}</span>
              <span class="metric-value">{{ m.value }}</span>
            </li>
          </ul>
        </div>

        <!-- Style deviations (scene metric vs chapter baseline) -->
        <div class="linguistic-block" data-testid="linguistic-deviations">
          <h4 class="linguistic-block-title">{{ ling.deviationsTitle }}</h4>
          <ul class="deviation-list" *ngIf="ling.deviations.length; else noDeviations">
            <li class="deviation-row" *ngFor="let d of ling.deviations" data-testid="deviation-row">
              <span class="deviation-metric">{{ d.metricLabel }}</span>
              <span class="deviation-values">
                {{ d.comparison }}<span class="deviation-values-raw"> ({{ formatNum(d.sceneValue) }} {{ ling.labels.rawVs }} {{ formatNum(d.chapterBaseline) }})</span>
              </span>
              <span class="deviation-note" *ngIf="d.note">{{ d.note }}</span>
            </li>
          </ul>
          <ng-template #noDeviations>
            <p class="muted" data-testid="deviations-empty">{{ ling.labels.noDeviations }}</p>
          </ng-template>
        </div>

        <!-- Consistency issues are rendered as navigable + dismissable suggestion cards by the
             Run/History tabs (sourced from result.suggestions, category consistency-*), so the cards
             themselves do not appear here. But when the run parsed successfully and produced ZERO
             consistency cards, the tabs render nothing for consistency - which reads as broken/blank.
             Show an explicit muted empty-state here, mirroring the deviations empty-state, so an
             analyzed-but-clean chapter reads as "analyzed, no issues". -->
        <p class="muted" data-testid="consistency-empty" *ngIf="ling.noConsistencyIssues && !ling.consistencyUndetectable">{{ ling.labels.noConsistencyIssues }}</p>
        <p class="muted" data-testid="consistency-undetectable" *ngIf="ling.consistencyUndetectable">{{ ling.labels.consistencyUndetectable }}</p>

        <!-- Parsed but empty, and there is non-trivial raw text: offer the raw response. -->
        <ng-container *ngIf="ling.emptyStructured && hasRawText">
          <p class="muted" data-testid="linguistic-empty-note">{{ ling.labels.noStructuredNote }}</p>
          <ng-container *ngTemplateOutlet="rawToggle"></ng-container>
        </ng-container>
      </ng-template>

      <!-- Shared opt-in raw-response toggle (mirrors the LineEdit run-tab pattern). -->
      <ng-template #rawToggle>
        <button
          type="button"
          class="linguistic-raw-toggle"
          data-testid="linguistic-raw-toggle"
          (click)="showRaw = !showRaw">
          {{ showRaw ? ling.labels.hideRaw : ling.labels.showRaw }}
        </button>
        <pre class="linguistic-raw" data-testid="linguistic-raw" *ngIf="showRaw">{{ result?.resultText }}</pre>
      </ng-template>
    </section>
  `,
  styles: [`
    .linguistic-view {
      display: flex;
      flex-direction: column;
      gap: 0.6rem;
      margin-top: 0.5rem;
    }
    .linguistic-summary {
      margin: 0;
      font-size: 0.9rem;
      line-height: 1.5;
      color: #333;
      padding-bottom: 0.4rem;
      border-bottom: 1px solid #eee;
    }
    .linguistic-block {
      display: flex;
      flex-direction: column;
      gap: 0.35rem;
    }
    .linguistic-block-title {
      margin: 0;
      font-size: 0.9rem;
      font-weight: 600;
    }
    .metric-list {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      grid-template-columns: 1fr auto;
      gap: 0.15rem 0.75rem;
    }
    .metric-row {
      display: contents;
    }
    .metric-label {
      font-size: 0.83rem;
      color: #555;
    }
    .metric-value {
      font-size: 0.83rem;
      font-weight: 600;
      color: #074799;
      text-align: end;
      font-variant-numeric: tabular-nums;
    }
    .deviation-list {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 0.35rem;
    }
    .deviation-row {
      display: flex;
      flex-direction: column;
      gap: 0.15rem;
      border: 1px solid #eee;
      border-inline-start: 3px solid #a8c4e6;
      border-radius: 4px;
      padding: 0.4rem 0.5rem;
      background: #f9fbff;
    }
    .deviation-metric {
      font-size: 0.85rem;
      font-weight: 600;
      color: #333;
    }
    .deviation-values {
      font-size: 0.82rem;
      color: #074799;
    }
    .deviation-values-raw {
      font-size: 0.78rem;
      color: #888;
      font-weight: 400;
    }
    .deviation-note {
      font-size: 0.8rem;
      line-height: 1.4;
      color: #555;
    }
    .muted {
      color: #666;
      font-size: 0.85rem;
    }
    .linguistic-raw-toggle {
      align-self: flex-start;
      padding: 0.25rem 0.5rem;
      border-radius: 4px;
      font-size: 0.8rem;
      cursor: pointer;
      border: 1px solid #ddd;
      background: #fff;
      color: #555;
    }
    .linguistic-raw {
      white-space: pre-wrap;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      font-size: 0.85rem;
      line-height: 1.5;
      margin: 0;
      padding: 0.5rem;
      border: 1px solid #eee;
      border-radius: 4px;
      background: #f9f9f9;
    }
  `]
})
export class LinguisticResultComponent implements OnChanges {
  @Input() result: AnalysisResultDto | null = null;

  /** Whether the opt-in raw-response block is currently expanded. */
  showRaw = false;

  /** Cached view model; recomputed only when the cache key (id + language + scope + sceneId + structuredResult + resultText + consistency count) changes. */
  private _viewCache: LinguisticViewModel | null = null;
  private _viewCacheKey: string | null = null;

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['result']) {
      // Collapse the raw view whenever the underlying result changes.
      this.showRaw = false;
    }
  }

  /** True when there is non-trivial raw text worth surfacing behind the toggle. */
  get hasRawText(): boolean {
    return (this.result?.resultText?.length ?? 0) > 20;
  }

  /**
   * Cached, localized linguistic view for the current result. Returns null for non-LinguisticAnalysis
   * results (so the host section is not rendered at all). JSON.parse runs at most once per distinct
   * (id + language + scope + sceneId + structuredResult + resultText) tuple.
   */
  get view(): LinguisticViewModel | null {
    const result = this.result;
    if (!result) return null;
    if ((result.analysisType || result.type) !== 'LinguisticAnalysis') return null;
    // emptyStructured depends on whether the result carries consistency suggestion DTOs, but those can
    // be populated on the same result object (same id/structuredResult/resultText) after the initial
    // render - e.g. when the persisted row's suggestions arrive. Include the consistency-suggestion
    // count in the cache key so the view recomputes and the "no structured content" note clears once
    // consistency cards exist.
    const consistencyCount = result.suggestions?.filter(s => isConsistencySuggestion(s)).length ?? 0;
    // scope + sceneId drive the deviation reference (chapter vs book) and thus the "בפרק/בספר" wording
    // and section title. They can change on the same result id/JSON (e.g. a run DTO that lacked scope is
    // later replaced by the persisted DTO that carries it), so they MUST be in the key - otherwise a
    // cached view keeps the wrong chapter/book wording.
    const cacheKey = `${result.id ?? ''}:${result.language ?? ''}:${result.scope ?? ''}:${result.sceneId ?? ''}:${result.structuredResult ?? ''}:${result.resultText ?? ''}:${consistencyCount}`;
    if (this._viewCacheKey !== cacheKey) {
      this._viewCache = this.buildLinguisticView(result);
      this._viewCacheKey = cacheKey;
    }
    return this._viewCache;
  }

  private buildLinguisticView(result: AnalysisResultDto): LinguisticViewModel {
    const isEnglish = (result.language || '').toLowerCase().startsWith('en');
    const lang: 'he' | 'en' = isEnglish ? 'en' : 'he';
    const labels = LINGUISTIC_LABELS[lang];
    const dir: 'rtl' | 'ltr' = isEnglish ? 'ltr' : 'rtl';
    // Scene-scope results compare against the chapter; chapter-scope results compare against the book.
    const reference: 'chapter' | 'book' =
      (result.sceneId || (result.scope ?? '').toLowerCase() === 'scene') ? 'chapter' : 'book';
    // Title must match the reference so the header does not contradict the per-row wording.
    const deviationsTitle = DEVIATIONS_TITLE[reference][lang];
    const metricsTitle = METRICS_TITLE[lang];

    // Prefer structuredResult, but fall back to resultText: some LinguisticAnalysis results store the
    // JSON only in resultText (as LineEditParserService also handles), and the History tab does not
    // render the raw resultText blob, so without this fallback valid output would show a false
    // "could not parse" state. The source is structuredResult when it is not blank, else resultText;
    // parseFailed when that one source is not a JSON object.
    const rawJson = result.structuredResult?.trim()
      ? result.structuredResult
      : (result.resultText?.trim() ? result.resultText : '');
    const parseFailed_early = { summary: '', metrics: [], metricsTitle, deviations: [], deviationsTitle, labels, dir, parseFailed: true as const, emptyStructured: false, noConsistencyIssues: false, consistencyUndetectable: false };
    if (!rawJson) {
      return parseFailed_early;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      return parseFailed_early;
    }

    // JSON.parse returns non-object primitives for valid JSON like `null`, `123` or `"text"`. Reading
    // fields off those (e.g. `parsed.summary` when parsed is null) throws during change detection and
    // breaks the Run/History tab, so treat anything that is not a plain object as a parse failure.
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return parseFailed_early;
    }
    const obj = parsed as Partial<LinguisticAnalysis> & { summary?: string };

    const summary = typeof obj.summary === 'string' ? obj.summary.trim() : '';

    const metrics = this.buildMetricRows(obj, lang);

    const rawDeviations = Array.isArray(obj.deviations) ? obj.deviations : [];
    const deviations: LinguisticDeviationRow[] = rawDeviations
      .filter(d => d && typeof d === 'object')
      .map(d => {
        const sceneValue = Number(d.sceneValue);
        const chapterBaseline = Number(d.chapterBaseline);
        return {
          metricLabel: this.metricLabel(d.metric, lang),
          sceneValue,
          chapterBaseline,
          note: d.note ?? '',
          comparison: this.deviationComparison(sceneValue, chapterBaseline, lang, reference)
        };
      });

    // Consistency issues are NOT parsed into cards here: they are rendered as navigable
    // suggestion cards by the Run/History tabs from result.suggestions (category consistency-*).
    const hasConsistency = result.suggestions?.some(s => isConsistencySuggestion(s)) ?? false;

    // Determine whether the parsed JSON contained a non-empty consistencyIssues array. This allows
    // distinguishing the "model found nothing" case from "model found issues but anchoring failed".
    const parsedConsistencyIssues = Array.isArray(obj.consistencyIssues) ? obj.consistencyIssues : [];
    const modelDetectedIssues = parsedConsistencyIssues.length > 0;

    // emptyStructured == the parse yielded NO structured content of any kind: no summary, no deviations,
    // no anchored consistency cards AND no consistencyIssues in the JSON. modelDetectedIssues MUST be
    // part of this: when the JSON carried consistencyIssues but anchoring dropped them all, the result
    // is not empty - it drives the consistencyUndetectable message - so leaving modelDetectedIssues out
    // would let the contradictory "no structured content" empty-note render alongside that message
    // whenever resultText is long enough to satisfy hasRawText.
    const emptyStructured = !summary && metrics.length === 0 && deviations.length === 0 && !hasConsistency && !modelDetectedIssues;

    // Parse succeeded and there are zero anchored consistency suggestion cards.
    // Two distinct states, mutually exclusive:
    //   noConsistencyIssues: genuinely clean run (zero anchored AND zero/absent structured issues)
    //   consistencyUndetectable: model returned issues in JSON but ALL were dropped during anchoring
    const noConsistencyIssues = !hasConsistency && !modelDetectedIssues;
    const consistencyUndetectable = !hasConsistency && modelDetectedIssues;
    return { summary, metrics, metricsTitle, deviations, deviationsTitle, labels, dir, parseFailed: false, emptyStructured, noConsistencyIssues, consistencyUndetectable };
  }

  /**
   * Flatten the model's syntax/morphology/style metric objects + grammaticalityScore into labelled,
   * pre-formatted rows in a stable, curated order. Only recognized keys with finite numeric values (or
   * known style descriptors) are shown; unknown/blank fields are skipped so a partial/garbled result never
   * renders "NaN" or a raw key. Percentage-style 0..1 scores (lexicalDensity, readability,
   * grammaticalityScore) are shown as percentages; descriptors (formality, voiceBalance) are localized.
   */
  private buildMetricRows(obj: Partial<LinguisticAnalysis>, lang: 'he' | 'en'): LinguisticMetricRow[] {
    const rows: LinguisticMetricRow[] = [];
    const push = (key: string, value: string) => {
      if (value) rows.push({ label: METRIC_LABELS[lang][key] ?? key, value });
    };
    const num = (v: unknown): string => {
      const n = Number(v);
      return Number.isFinite(n) ? this.formatNum(n) : '';
    };
    const pct = (v: unknown): string => {
      const n = Number(v);
      return Number.isFinite(n) ? `${Math.min(100, Math.max(0, Math.round(n * 100)))}%` : '';
    };
    const descriptor = (v: unknown): string => {
      if (typeof v !== 'string' || !v.trim()) return '';
      const key = v.trim().toLowerCase();
      return STYLE_VALUE_LABELS[lang][key] ?? v.trim();
    };

    const syntax = (obj.syntaxMetrics ?? {}) as Record<string, unknown>;
    const morph = (obj.morphologyMetrics ?? {}) as Record<string, unknown>;
    const style = (obj.styleMetrics ?? {}) as Record<string, unknown>;

    push('sentenceCount', num(syntax['sentenceCount']));
    push('averageSentenceLength', num(syntax['averageSentenceLength']));
    push('complexSentences', num(syntax['complexSentences']));
    push('wordCount', num(morph['wordCount']));
    push('uniqueWords', num(morph['uniqueWords']));
    push('averageWordLength', num(morph['averageWordLength']));
    push('lexicalDensity', pct(morph['lexicalDensity']));
    push('formality', descriptor(style['formality']));
    push('readability', pct(style['readability']));
    push('voiceBalance', descriptor(style['voiceBalance']));
    push('grammaticalityScore', pct(obj.grammaticalityScore));

    return rows;
  }

  /** Format a number for display: integers as-is, floats to 2 dp (trailing ".00" stripped). */
  formatNum(x: number): string {
    if (!Number.isFinite(x)) return '-';
    if (Number.isInteger(x)) return String(x);
    const fixed = Number(x).toFixed(2);
    return fixed.endsWith('.00') ? String(Math.round(x)) : fixed;
  }

  /** Localized, human-readable label for a metric key (e.g. averageSentenceLength). Falls back to the raw key. */
  private metricLabel(metric: string | undefined, lang: 'he' | 'en'): string {
    const key = metric ?? '';
    return METRIC_LABELS[lang][key] ?? key;
  }

  /** Friendly plain-language comparison phrase for a deviation row. */
  private deviationComparison(sceneValue: number, chapterBaseline: number, lang: 'he' | 'en', reference: 'chapter' | 'book'): string {
    const rel = chapterBaseline !== 0
      ? Math.abs(sceneValue - chapterBaseline) / Math.abs(chapterBaseline)
      : (sceneValue !== chapterBaseline ? 1 : 0);
    if (rel < 0.01) return DEVIATION_COMPARISON_PHRASES[reference][lang]['same'];
    const direction: 'higher' | 'lower' = sceneValue > chapterBaseline ? 'higher' : 'lower';
    const magnitude: 'slightly' | 'notably' | 'much' = rel < 0.10 ? 'slightly' : (rel <= 0.30 ? 'notably' : 'much');
    return DEVIATION_COMPARISON_PHRASES[reference][lang][`${magnitude}-${direction}`];
  }
}

/**
 * Localized strings for the linguistic view. This client has no i18n framework / translation files,
 * so localization follows the existing in-component label-map pattern (see SuggestionCardComponent
 * getCategoryLabel). Hebrew is the product default; English is used only when the result language is
 * English. he/en kept at strict parity. No em-dash in any user-facing string.
 */
const LINGUISTIC_LABELS: Record<'he' | 'en', LinguisticViewModel['labels']> = {
  he: {
    noDeviations: 'לא נמצאו חריגות סגנון משמעותיות.',
    noConsistencyIssues: 'לא נמצאו בעיות עקביות.',
    consistencyUndetectable: 'בעיות עקביות זוהו אך לא ניתן היה לאתר אותן בטקסט.',
    rawVs: 'לעומת',
    couldNotParse: 'לא ניתן היה לפרסר את תוצאת הניתוח.',
    showRaw: 'הצג תגובה גולמית',
    hideRaw: 'הסתר תגובה גולמית',
    noStructuredNote: 'לא נמצא תוכן מובנה - ייתכן שהמודל החזיר פלט שלא ניתן לפרסר במלואו.'
  },
  en: {
    noDeviations: 'No significant style deviations found.',
    noConsistencyIssues: 'No consistency issues found.',
    consistencyUndetectable: 'Consistency issues were detected but could not be located in the text.',
    rawVs: 'vs',
    couldNotParse: 'Could not parse the analysis result.',
    showRaw: 'Show raw response',
    hideRaw: 'Hide raw response',
    noStructuredNote: 'No structured content found - the model may have returned output that could not be fully parsed.'
  }
};

/**
 * Reference-aware deviations section title. The deviations compare the analyzed unit against either
 * the chapter (scene scope) or the book (chapter scope); the title must match that reference so it
 * does not contradict the per-row wording. Keyed by reference, then by language. he/en parity.
 * No em-dash in any string.
 *
 * DRAFT: the Hebrew "חריגות סגנון מהספר" header requires native-speaker validation before release.
 */
const DEVIATIONS_TITLE: Record<'chapter' | 'book', Record<'he' | 'en', string>> = {
  chapter: {
    he: 'חריגות סגנון מהפרק',
    en: 'Style deviations from chapter',
  },
  book: {
    he: 'חריגות סגנון מהספר',
    en: 'Style deviations from book',
  },
};

/** Localized title for the computed-metrics section. he/en parity. No em-dash. */
const METRICS_TITLE: Record<'he' | 'en', string> = {
  he: 'מדדים לשוניים',
  en: 'Linguistic metrics',
};

/** Localized, human-readable names for the metric keys emitted by the backend. he/en parity. */
const METRIC_LABELS: Record<'he' | 'en', Record<string, string>> = {
  he: {
    averageSentenceLength: 'אורך משפט ממוצע',
    sentenceCount: 'מספר משפטים',
    complexSentences: 'משפטים מורכבים',
    shortestSentence: 'המשפט הקצר ביותר',
    longestSentence: 'המשפט הארוך ביותר',
    wordCount: 'מספר מילים',
    uniqueWords: 'מילים ייחודיות',
    averageWordLength: 'אורך מילה ממוצע',
    lexicalDensity: 'עושר אוצר המילים',
    readability: 'קריאוּת',
    formality: 'משלב',
    voiceBalance: 'איזון קול פעיל/סביל',
    grammaticalityScore: 'תקינות דקדוקית'
  },
  en: {
    averageSentenceLength: 'Average sentence length',
    sentenceCount: 'Sentence count',
    complexSentences: 'Complex sentences',
    shortestSentence: 'Shortest sentence',
    longestSentence: 'Longest sentence',
    wordCount: 'Word count',
    uniqueWords: 'Unique words',
    averageWordLength: 'Average word length',
    lexicalDensity: 'Vocabulary richness',
    readability: 'Readability',
    formality: 'Register',
    voiceBalance: 'Active/passive voice balance',
    grammaticalityScore: 'Grammaticality'
  }
};

/**
 * Localized display values for the descriptor-style metrics (formality, voiceBalance), keyed by the raw
 * lowercased model value. Unknown values fall back to the raw string, so a new descriptor the model invents
 * is shown verbatim rather than dropped. he/en parity. No em-dash.
 */
const STYLE_VALUE_LABELS: Record<'he' | 'en', Record<string, string>> = {
  he: {
    literary: 'ספרותי',
    formal: 'רשמי',
    neutral: 'ניטרלי',
    informal: 'לא רשמי',
    casual: 'יומיומי',
    conversational: 'שיחתי', // DRAFT he - needs native review
    mixed: 'מעורב',
    active: 'פעיל',
    passive: 'סביל',
    balanced: 'מאוזן',
  },
  en: {
    literary: 'Literary',
    formal: 'Formal',
    neutral: 'Neutral',
    informal: 'Informal',
    casual: 'Casual',
    conversational: 'Conversational',
    mixed: 'Mixed',
    active: 'Active',
    passive: 'Passive',
    balanced: 'Balanced',
  }
};

/**
 * Friendly plain-language phrases for the comparison of a metric against a reference baseline.
 * Keyed first by reference ('chapter' | 'book'), then by language ('he' | 'en'), then by
 * magnitude-direction key (or 'same').
 * Full pre-translated phrases are used (no template concatenation) to keep Hebrew grammar correct.
 * he/en parity. No em-dash in any string.
 *
 * DRAFT: Hebrew "בפרק"/"בספר" wording requires native-speaker validation before release.
 */
const DEVIATION_COMPARISON_PHRASES: Record<'chapter' | 'book', Record<'he' | 'en', Record<string, string>>> = {
  chapter: {
    he: {
      'same':            'דומה לרגיל בפרק',
      'slightly-higher': 'מעט גבוה מהרגיל בפרק',
      'notably-higher':  'גבוה משמעותית מהרגיל בפרק',
      'much-higher':     'גבוה בהרבה מהרגיל בפרק',
      'slightly-lower':  'מעט נמוך מהרגיל בפרק',
      'notably-lower':   'נמוך משמעותית מהרגיל בפרק',
      'much-lower':      'נמוך בהרבה מהרגיל בפרק',
    },
    en: {
      'same':            "about the same as the chapter's usual",
      'slightly-higher': "slightly above the chapter's usual",
      'notably-higher':  "notably above the chapter's usual",
      'much-higher':     "much above the chapter's usual",
      'slightly-lower':  "slightly below the chapter's usual",
      'notably-lower':   "notably below the chapter's usual",
      'much-lower':      "much below the chapter's usual",
    },
  },
  book: {
    he: {
      'same':            'דומה לרגיל בספר',
      'slightly-higher': 'מעט גבוה מהרגיל בספר',
      'notably-higher':  'גבוה משמעותית מהרגיל בספר',
      'much-higher':     'גבוה בהרבה מהרגיל בספר',
      'slightly-lower':  'מעט נמוך מהרגיל בספר',
      'notably-lower':   'נמוך משמעותית מהרגיל בספר',
      'much-lower':      'נמוך בהרבה מהרגיל בספר',
    },
    en: {
      'same':            "about the same as the book's usual",
      'slightly-higher': "slightly above the book's usual",
      'notably-higher':  "notably above the book's usual",
      'much-higher':     "much above the book's usual",
      'slightly-lower':  "slightly below the book's usual",
      'notably-lower':   "notably below the book's usual",
      'much-lower':      "much below the book's usual",
    },
  },
};
