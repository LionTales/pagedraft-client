import { Component, Input, Output, EventEmitter, OnInit, OnChanges, OnDestroy, SimpleChanges } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Subscription } from 'rxjs';
import { LanguageEngineService } from '../../core/services/language-engine.service';
import { LanguageIssue } from '../../core/models/language-engine';
import { resolveCardLang } from '../analysis-panel/card-lang';

/** Emitted when user applies a suggestion (range) or full rewrite. Editor uses this to replace content. */
export interface ApplyCorrectionEvent {
  text: string;
  startOffset?: number;
  endOffset?: number;
  /** Optional: original text that was replaced (for version label / display). */
  originalText?: string;
  /** Optional: analysis result id when applying a proofread suggestion (for version history / revert outcome). */
  analysisId?: string;
  /** When true, do not create a new document version (e.g. Redo re-applies an existing suggestion without adding another revert snapshot). */
  skipCreatingVersion?: boolean;
  /** Optional: stable id of the AnalysisSuggestion row that produced this correction (for linking document versions). */
  suggestionId?: string;
}

@Component({
  selector: 'app-issue-panel',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="issue-panel">
      <header class="panel-header">
        <h3>{{ titleLabel }}</h3>
        <div class="header-actions">
          <!-- b2: on the deployment that exists, the checker cannot work on Hebrew, so a Hebrew book
               gets the note below instead of a button that does nothing and then explains itself.
               be-c02 CORRECTED THE REASON: this used to say "LanguageToolEngine returns Issues=[] on its
               Hebrew branch by design", which the engine does not do. It has FOUR Hebrew outcomes, and
               only two are empty - see {@link canDetect} for the list and for why the hidden button
               stays keyed on the book's language anyway. -->
          <button
            *ngIf="canDetect"
            type="button"
            class="pd-btn pd-btn-ghost"
            [disabled]="isDetecting"
            (click)="detectIssues()">
            {{ isDetecting ? detectingLabel : detectLabel }}
          </button>
          <button
            type="button"
            class="pd-btn pd-btn-ghost"
            [disabled]="!canRewrite || isRewriting"
            (click)="rewriteText()">
            {{ isRewriting ? rewritingLabel : rewriteLabel }}
          </button>
        </div>
      </header>

      <div class="service-unavailable-banner" *ngIf="serviceUnavailableMessage">
        <span class="banner-icon" aria-hidden="true">ℹ️</span>
        <p class="banner-text">{{ serviceUnavailableMessage }}</p>
      </div>

      <!-- b2: an HTTP failure used to be a console line only, so a 500 rendered exactly like
           "no issues found". It gets its own banner, distinct from the checker-unavailable one. -->
      <div class="request-error-banner" *ngIf="requestErrorMessage" role="alert">
        <span class="banner-icon" aria-hidden="true">⚠️</span>
        <p class="banner-text">{{ requestErrorMessage }}</p>
      </div>

      <section class="issues-section" *ngIf="issues.length > 0; else noIssues">
        <div class="issues-summary">
          <span class="pd-chip pd-chip-error" *ngIf="errorCount > 0">
            {{ errorChipLabel }}
          </span>
          <span class="pd-chip pd-chip-warn" *ngIf="warningCount > 0">
            {{ warningChipLabel }}
          </span>
          <span class="pd-chip" *ngIf="infoCount > 0">
            {{ infoChipLabel }}
          </span>
        </div>

        <div class="issues-list">
          <div
            *ngFor="let issue of issues; let i = index"
            class="issue-item"
            [class.error]="issue.severity === 'error'"
            [class.warning]="issue.severity === 'warning'"
            [class.info]="issue.severity === 'info'">
            <div class="issue-header">
              <span class="issue-category">{{ issue.category }}</span>
              <span class="issue-offset">[{{ issue.startOffset }}-{{ issue.endOffset }}]</span>
              <span class="issue-confidence" *ngIf="issue.confidence < 0.9">
                {{ (issue.confidence * 100).toFixed(0) }}% confidence
              </span>
            </div>
            <div class="issue-message">{{ issue.message }}</div>
            <div class="issue-suggestions" *ngIf="issue.suggestions.length > 0">
              <span class="suggestions-label">{{ suggestionsLabel }}</span>
              <button
                *ngFor="let suggestion of issue.suggestions.slice(0, 10)"
                type="button"
                class="suggestion-btn"
                (click)="applySuggestion(issue, suggestion)">
                {{ suggestion }}
              </button>
              <span class="suggestions-more" *ngIf="issue.suggestions.length > 10">
                {{ moreLabel(issue.suggestions.length - 10) }}
              </span>
            </div>
            <div class="issue-actions">
              <button
                type="button"
                class="pd-btn pd-btn-link"
                (click)="highlightIssue(issue)">
                {{ highlightLabel }}
              </button>
              <button
                type="button"
                class="pd-btn pd-btn-link"
                (click)="dismissIssue(i)">
                {{ dismissLabel }}
              </button>
            </div>
          </div>
        </div>
      </section>

      <ng-template #noIssues>
        <div class="no-issues pd-empty">
          <!-- f01: AT MOST ONE line renders, and WHICH one is decided in ONE place
               ({@link emptyStateLine}) rather than by three independent *ngIf conjunctions. Three
               conjunctions are how the previous partial fix shipped: the clean line was gated against
               the unavailable banner and NOT against the request-error banner, so an English chapter
               that had already loaded clean and then failed a Detect said "No issues detected. Great!"
               directly under "The language check failed". A getter with a total order cannot leave a
               cell of that cross product open. -->
          <p *ngIf="emptyStateLine === 'unsupported'" class="detect-unsupported-note">{{ detectUnsupportedNote }}</p>
          <p *ngIf="emptyStateLine === 'prompt'" class="detect-prompt">{{ emptyPromptLabel }}</p>
          <p *ngIf="emptyStateLine === 'clean'" class="no-issues-clean">{{ emptyCleanLabel }}</p>
        </div>
      </ng-template>

      <section class="rewrite-section" *ngIf="rewrittenText">
        <h4>{{ rewrittenTextLabel }}</h4>
        <div class="rewrite-preview">{{ rewrittenText }}</div>
        <div class="rewrite-actions">
          <button
            type="button"
            class="pd-btn pd-btn-primary"
            (click)="applyRewrite()">
            {{ applyRewriteLabel }}
          </button>
          <button
            type="button"
            class="pd-btn pd-btn-ghost"
            (click)="dismissRewrite()">
            {{ dismissLabel }}
          </button>
        </div>
      </section>
    </div>
  `,
  styles: [`
    .issue-panel {
      display: flex;
      flex-direction: column;
      height: 100%;
      gap: var(--pd-space-4);
    }
    .panel-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--pd-space-3);
      margin-block-end: var(--pd-space-2);
    }
    .panel-header h3 {
      margin: 0;
      font-size: var(--pd-text-h5);
      font-weight: var(--pd-weight-bold);
    }
    .header-actions {
      display: flex;
      gap: var(--pd-space-2);
    }
    .issues-section {
      flex: 1;
      min-block-size: 0;
      display: flex;
      flex-direction: column;
      gap: var(--pd-space-3);
    }
    .issues-summary {
      display: flex;
      gap: var(--pd-space-3);
      flex-wrap: wrap;
    }
    .issues-list {
      flex: 1;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: var(--pd-space-3);
    }
    .issue-item {
      padding: var(--pd-space-3);
      border-radius: var(--pd-radius-md);
      border: 1px solid var(--pd-border);
      background: var(--pd-surface);
    }
    .issue-item.error {
      border-inline-start: 3px solid var(--pd-sev-high);
    }
    .issue-item.warning {
      border-inline-start: 3px solid var(--pd-sev-med);
    }
    .issue-item.info {
      border-inline-start: 3px solid var(--pd-primary-400);
    }
    .issue-header {
      display: flex;
      gap: var(--pd-space-3);
      align-items: center;
      margin-block-end: var(--pd-space-2);
      font-size: var(--pd-text-caption);
    }
    .issue-category {
      font-weight: var(--pd-weight-bold);
      text-transform: capitalize;
    }
    .issue-offset {
      color: var(--pd-text-secondary);
      font-family: var(--pd-font-mono);
    }
    .issue-confidence {
      color: var(--pd-text-muted);
      font-size: var(--pd-text-caption);
    }
    .issue-message {
      margin-block-end: var(--pd-space-2);
      font-size: var(--pd-text-body-sm);
      line-height: var(--pd-lh-body-sm);
    }
    .issue-suggestions {
      margin-block-end: var(--pd-space-2);
      display: flex;
      flex-wrap: wrap;
      gap: var(--pd-space-2);
      align-items: center;
    }
    .suggestions-label {
      font-size: var(--pd-text-caption);
      color: var(--pd-text-secondary);
    }
    .suggestion-btn {
      padding: var(--pd-space-1) var(--pd-space-3);
      border-radius: var(--pd-radius-sm);
      border: 1px solid var(--pd-primary-300);
      background: var(--pd-surface);
      color: var(--pd-primary-600);
      cursor: pointer;
      font-family: var(--pd-font-ui);
      font-size: var(--pd-text-caption);
      transition: background var(--pd-dur-fast) var(--pd-ease);
    }
    .suggestion-btn:hover {
      background: var(--pd-primary-50);
    }
    .suggestions-more {
      font-size: var(--pd-text-caption);
      color: var(--pd-text-muted);
    }
    .issue-actions {
      display: flex;
      gap: var(--pd-space-3);
      margin-block-start: var(--pd-space-2);
    }
    .no-issues {
      padding: var(--pd-space-5);
      text-align: center;
    }
    .rewrite-section {
      border-block-start: 1px solid var(--pd-divider);
      padding-block-start: var(--pd-space-4);
      display: flex;
      flex-direction: column;
      gap: var(--pd-space-3);
    }
    .rewrite-section h4 {
      margin: 0;
      font-size: var(--pd-text-body-sm);
      font-weight: var(--pd-weight-bold);
    }
    .rewrite-preview {
      padding: var(--pd-space-3);
      border-radius: var(--pd-radius-md);
      border: 1px solid var(--pd-border);
      background: var(--pd-surface-sunken);
      font-size: var(--pd-text-body-sm);
      line-height: var(--pd-lh-body-sm);
      max-block-size: 200px;
      overflow-y: auto;
      white-space: pre-wrap;
    }
    .rewrite-actions {
      display: flex;
      gap: var(--pd-space-3);
    }
    .service-unavailable-banner {
      display: flex;
      align-items: flex-start;
      gap: var(--pd-space-3);
      padding: var(--pd-space-3) var(--pd-space-4);
      border-radius: var(--pd-radius-md);
      background: var(--pd-info-bg);
      border: 1px solid var(--pd-primary-100);
      font-size: var(--pd-text-body-sm);
    }
    .request-error-banner {
      display: flex;
      align-items: flex-start;
      gap: var(--pd-space-3);
      padding: var(--pd-space-3) var(--pd-space-4);
      border-radius: var(--pd-radius-md);
      background: var(--pd-surface-sunken);
      border: 1px solid var(--pd-sev-high);
      font-size: var(--pd-text-body-sm);
    }
    .banner-icon { font-size: var(--pd-text-body); }
    .banner-text {
      margin: 0;
      color: var(--pd-primary-900);
      line-height: var(--pd-lh-body-sm);
    }
    .request-error-banner .banner-text { color: var(--pd-text); }
    .detect-unsupported-note {
      margin: 0;
      line-height: var(--pd-lh-body-sm);
    }
  `]
})
export class IssuePanelComponent implements OnInit, OnChanges, OnDestroy {
  @Input() bookId?: string;
  @Input() chapterId?: string;
  /** Book-scoped chrome language: Hebrew default, English only for an English book. */
  @Input() bookLanguage: string | null = null;
  @Output() issueHighlighted = new EventEmitter<LanguageIssue>();
  @Output() rewriteApplied = new EventEmitter<ApplyCorrectionEvent>();

  /**
   * Chrome language: 'he' default, 'en' only for an English book. Goes through the shared
   * `resolveCardLang` (card-lang.ts) so this panel cannot drift from the other card-lang consumers; no
   * result DTO exists here, so only the book language is passed.
   */
  get langKey(): 'he' | 'en' {
    return resolveCardLang(null, this.bookLanguage);
  }

  /**
   * Whether the Detect affordance is offered: only for an English book, since {@link langKey} maps every
   * other language to 'he'. For Hebrew, no deployed server can check it: upstream LanguageTool ships no Hebrew module, no image or compose file in either repo
   * starts one, and `appsettings.Production.json` has no `LanguageEngine` section. That is a fact about
   * the deployment, not the language. A Hebrew chapter has four outcomes and only two are empty: a
   * server that accepts `language=he` returns real issues; a `400` whose `language=auto` retry succeeds
   * returns that run's matches with `unavailable: true` and no code; a `400` whose retry fails returns
   * `[]` with `hebrew-unsupported`; off / unreachable / timed out returns `[]` with its own code. Key this
   * on the server's `languageToolCode` (the GET already returns it) in the same change that deploys a
   * Hebrew-capable server, not before: until then it is neither observable nor verifiable.
   *
   * The axis is the BOOK's language (`bookLanguage`, bound from `book.language`), not the chapter's text:
   * an English book whose chapter holds Hebrew keeps the button, and `hebrew-unsupported` banners there.
   */
  get canDetect(): boolean {
    return this.langKey !== 'he';
  }

  // DRAFT Hebrew - flag for native-speaker review before sign-off.
  get titleLabel(): string { return this.langKey === 'he' ? 'בעיות שפה' : 'Language Issues'; }
  /**
   * The Hebrew arms of `detectLabel`, `detectingLabel`, `emptyPromptLabel` and `emptyCleanLabel` never
   * render: {@link canDetect} is `langKey !== 'he'` and reads only the BOOK's language, so no server
   * capability, config flag or response field can turn them on. Only a code change keying
   * {@link canDetect} on a capability the server reports would. They stay so that change does not
   * become a silent English regression.
   */
  get detectLabel(): string { return this.langKey === 'he' ? 'אתר בעיות' : 'Detect Issues'; }
  get detectingLabel(): string { return this.langKey === 'he' ? 'מאתר...' : 'Detecting...'; }
  get rewriteLabel(): string { return this.langKey === 'he' ? 'שכתב' : 'Rewrite'; }
  get rewritingLabel(): string { return this.langKey === 'he' ? 'משכתב...' : 'Rewriting...'; }
  get suggestionsLabel(): string { return this.langKey === 'he' ? 'הצעות:' : 'Suggestions:'; }
  get highlightLabel(): string { return this.langKey === 'he' ? 'הדגש' : 'Highlight'; }
  get dismissLabel(): string { return this.langKey === 'he' ? 'התעלם' : 'Dismiss'; }
  get rewrittenTextLabel(): string { return this.langKey === 'he' ? 'טקסט משוכתב' : 'Rewritten Text'; }
  get applyRewriteLabel(): string { return this.langKey === 'he' ? 'החל שכתוב' : 'Apply Rewrite'; }
  get emptyPromptLabel(): string {
    return this.langKey === 'he'
      ? 'לחצו על "אתר בעיות" כדי לבדוק בעיות שפה.'
      : 'Click "Detect Issues" to check for language issues.';
  }
  get emptyCleanLabel(): string {
    return this.langKey === 'he' ? 'לא נמצאו בעיות. מצוין!' : 'No issues detected. Great!';
  }

  /** Count chips: natural Hebrew plural (no trailing English 's'); Hebrew has no singular/plural noun form switch here. */
  get errorChipLabel(): string {
    return this.langKey === 'he'
      ? `${this.errorCount} שגיאות`
      : `${this.errorCount} error${this.errorCount !== 1 ? 's' : ''}`;
  }
  get warningChipLabel(): string {
    return this.langKey === 'he'
      ? `${this.warningCount} אזהרות`
      : `${this.warningCount} warning${this.warningCount !== 1 ? 's' : ''}`;
  }
  get infoChipLabel(): string {
    return this.langKey === 'he' ? `${this.infoCount} מידע` : `${this.infoCount} info`;
  }

  /** "+ N more" suggestions overflow. */
  moreLabel(n: number): string {
    return this.langKey === 'he' ? `+ ${n} נוספות` : `+ ${n} more`;
  }

  /** Fallback copy when the language checker (e.g. LanguageTool) is unavailable. */
  get serviceUnavailableFallback(): string {
    return this.langKey === 'he' ? 'בודק השפה אינו זמין.' : 'The language checker is not available.';
  }

  /**
   * The note that stands in for the detect button on a Hebrew book. DRAFT he - needs native review.
   * It points at the pass that DOES handle Hebrew rather than leaving the reader with a dead end.
   */
  get detectUnsupportedNote(): string {
    return this.langKey === 'he'
      ? 'בודק השפה האוטומטי אינו תומך בעברית, ולכן איתור בעיות אינו זמין בספר הזה. להגהה בעברית אפשר להריץ את מעבר "הגהה" בלשונית "ניתוח".'
      : 'The automatic language checker does not support Hebrew, so issue detection is not available for this book. For Hebrew, run the Proofread pass in the Analysis tab.';
  }

  /** Localized banner for an HTTP failure, so a 5xx is distinguishable from "no issues found". */
  get requestFailedLabel(): string {
    return this.langKey === 'he'
      ? 'בדיקת השפה נכשלה. אפשר לנסות שוב.' // DRAFT he - needs native review
      : 'The language check failed. Please try again.';
  }

  /**
   * Code -> localized sentence, keyed on the API's `ServiceUnavailableCode` values
   * (`LanguageToolEngine.Codes`). The four keys are not every unavailable response: the `he`
   * auto-retry-success path is `ServiceUnavailable = true` with no code. Any other value, that path and a
   * legacy message-only payload included, falls back to {@link serviceUnavailableFallback}. The server's
   * own sentence is never rendered: it is English, and this panel is Hebrew by default.
   * DRAFT he on all four - needs native review.
   */
  private static readonly UNAVAILABLE_COPY: Readonly<Record<string, { he: string; en: string }>> = {
    'hebrew-unsupported': {
      he: 'בודק השפה אינו תומך בעברית, ולכן הטקסט הזה לא נבדק.',
      en: 'The language checker does not support Hebrew, so this text was not checked.',
    },
    disabled: {
      he: 'בודק השפה כבוי בהגדרות השרת.',
      en: 'The language checker is turned off in the server settings.',
    },
    unavailable: {
      he: 'בודק השפה אינו זמין כרגע. אפשר לנסות שוב מאוחר יותר.',
      en: 'The language checker is not available right now. Please try again later.',
    },
    timeout: {
      he: 'בודק השפה לא הגיב בזמן. אפשר לנסות שוב.',
      en: 'The language checker did not respond in time. Please try again.',
    },
  };

  /** Resolve an unavailable reason to localized copy, falling back for an unknown or absent code. */
  unavailableCopyFor(code: string | null | undefined): string {
    const entry = code ? IssuePanelComponent.UNAVAILABLE_COPY[code] : undefined;
    return entry ? entry[this.langKey] : this.serviceUnavailableFallback;
  }

  /** The one code that names the EXPECTED absence on a Hebrew book. Must equal `LanguageToolEngine.Codes.HebrewUnsupported`. */
  private static readonly HEBREW_UNSUPPORTED_CODE = 'hebrew-unsupported';

  /**
   * The legacy (code-less) spelling of that same expected absence: an API build without
   * `languageToolCode` sends only the English `languageToolMessage`, which on the Hebrew branch is "The
   * language checker doesn't support Hebrew. ...". Deliberately narrow, matching a NEGATED "support
   * Hebrew" and nothing else: the other legacy sentences ("turned off in settings", "isn't available
   * right now", "took too long to respond") must fall through to the banner, and so must the auto-retry
   * path's "Checked using auto-detected language ...", which names no language and whose check did run.
   */
  private static readonly LEGACY_HEBREW_UNSUPPORTED_MESSAGE =
    /(?:does\s+not|doesn.?t|cannot|can\s*not|can.?t|no)\s+support\s+hebrew/i;

  /**
   * Is this absence the EXPECTED one on this book, the one {@link detectUnsupportedNote} already states?
   * This is the whole suppression rule. Do not key it on `!canDetect` alone: that swallows a real outage
   * (off, unreachable, timed out) on a Hebrew book behind a wrong "does not support Hebrew".
   * Three clauses, in order:
   *  1. `canDetect` true (an English book): nothing is expected, so every reason banners, including
   *     `hebrew-unsupported` for a chapter that holds Hebrew text.
   *  2. A code present and not `hebrew-unsupported`: a real, named reason, which banners.
   *  3. No code: only the legacy Hebrew-unsupported sentence counts. Anything else, an absent message
   *     included, is an outage; an over-reported outage is visible, a swallowed one is not.
   */
  private isExpectedAbsence(code: unknown, message: unknown): boolean {
    if (this.canDetect) return false;
    if (typeof code === 'string' && code.length > 0) {
      return code === IssuePanelComponent.HEBREW_UNSUPPORTED_CODE;
    }
    return typeof message === 'string'
      && IssuePanelComponent.LEGACY_HEBREW_UNSUPPORTED_MESSAGE.test(message);
  }

  issues: LanguageIssue[] = [];
  rewrittenText?: string;
  isDetecting = false;
  isRewriting = false;
  hasDetected = false;
  /** Shown when the language checker (e.g. LanguageTool) is unavailable. */
  serviceUnavailableMessage: string | null = null;
  /** Shown when the request itself failed (network / 5xx), distinct from a checker that answered. */
  requestErrorMessage: string | null = null;

  /**
   * Which empty-state line renders, as ONE total function of {he, en} x {not-yet-detected,
   * detected-clean} x {no banner, unavailable banner, request-error banner}, so "exactly one statement
   * per cell, or none" is a property of the code and two contradictory statements in one cell are
   * impossible. The order IS the rule:
   *  1. `none` - a banner is speaking, and it is the only statement in its cell. Both banners say the text
   *     was NOT checked, so no line about the text sits under either: not the clean claim, not the prompt
   *     (it would invite a second press while the failure is on screen), not the capability note (it
   *     would tell the reader an outage on a Hebrew book is expected and not worth retrying). The banner
   *     outranks the note because an outage is about THIS request and is the one the reader can act on.
   *  2. `unsupported` - the checker cannot work on this book, so the capability note stands in for the
   *     missing button. The `hebrew-unsupported` response sets no banner, so it lands here.
   *  3. `clean` / `prompt` - the checker ran and found nothing, or has not run yet.
   * `detected-with-issues` never reaches here: the template renders the issue list whenever
   * `issues.length > 0`.
   */
  get emptyStateLine(): 'unsupported' | 'prompt' | 'clean' | 'none' {
    if (this.requestErrorMessage || this.serviceUnavailableMessage) return 'none';
    if (!this.canDetect) return 'unsupported';
    return this.hasDetected ? 'clean' : 'prompt';
  }

  get errorCount(): number {
    return this.issues.filter(i => i.severity === 'error').length;
  }

  get warningCount(): number {
    return this.issues.filter(i => i.severity === 'warning').length;
  }

  get infoCount(): number {
    return this.issues.filter(i => i.severity === 'info').length;
  }

  get canRewrite(): boolean {
    return this.issues.length > 0 && !this.isDetecting;
  }

  /**
   * The (bookId, chapterId) tuple a request was issued FOR, captured at issue time. Every response
   * handler compares it against the panel's live tuple before touching anything: an issue's offsets index
   * ONE chapter's text and `applySuggestion` emits them straight to the editor, so a response that lands
   * after the reader moved on would apply chapter A's range into chapter B's document.
   */
  private requestKeyFor(bookId?: string, chapterId?: string): string {
    return `${bookId ?? ''}||${chapterId ?? ''}`;
  }

  private get currentRequestKey(): string {
    return this.requestKeyFor(this.bookId, this.chapterId);
  }

  /**
   * The one in-flight issue fetch, GET or detect. Both kinds write the same fields (`issues`,
   * `hasDetected`, the banners), so a second fetch of either kind supersedes the first rather than
   * racing it: the stale-context guard cannot settle two requests for the SAME key resolving out of
   * order, and there the older, slower one would win.
   */
  private inFlightFetch?: Subscription;
  /** Same rule for the rewrite call, which owns `rewrittenText` and the `isRewriting` latch. */
  private inFlightRewrite?: Subscription;

  /**
   * Drop the in-flight fetch and lower its latch in the same place. Unsubscribing destroys the handlers
   * that would have lowered `isDetecting`, and a stranded `isDetecting` disables the Detect button for
   * the rest of the panel's life. So the cancel point owns the latch; a caller about to issue its own
   * request raises it again afterwards.
   */
  private cancelInFlightFetch(): void {
    this.inFlightFetch?.unsubscribe();
    this.inFlightFetch = undefined;
    this.isDetecting = false;
  }

  /** The rewrite counterpart, with its own latch lowered at the same cancel point. */
  private cancelInFlightRewrite(): void {
    this.inFlightRewrite?.unsubscribe();
    this.inFlightRewrite = undefined;
    this.isRewriting = false;
  }

  constructor(private languageEngineService: LanguageEngineService) {}

  ngOnInit(): void {
    if (this.bookId && this.chapterId) {
      this.loadIssues();
    }
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['bookId'] || changes['chapterId']) {
      // Cancel BEFORE resetting, so the abandoned request cannot write into the new context. Both
      // cancels lower their own latch, which keeps a chapter switch during a detect from stranding the
      // button at "Detecting...".
      this.cancelInFlightFetch();
      this.cancelInFlightRewrite();
      this.issues = [];
      this.rewrittenText = undefined;
      this.hasDetected = false;
      this.serviceUnavailableMessage = null;
      this.requestErrorMessage = null;
      if (this.bookId && this.chapterId) {
        this.loadIssues();
      }
    }
  }

  /** A panel torn down mid-request must not keep a live subscription writing into a dead view. */
  ngOnDestroy(): void {
    this.cancelInFlightFetch();
    this.cancelInFlightRewrite();
  }

  /**
   * Set (or clear) the checker-unavailable banner from a response. Suppressed only for the expected
   * absence ({@link isExpectedAbsence}), not for a whole language: on a Hebrew book "does not support
   * Hebrew" is what {@link detectUnsupportedNote} already states, and every other reason (off,
   * unreachable, timed out, unrecognized) is news that banners in the reader's language.
   *
   * `message` exists only for the code-less legacy payload and is never rendered (it is the server's
   * English); it is read only to tell the legacy expected absence apart from a legacy outage.
   */
  private applyUnavailable(unavailable: unknown, code: unknown, message: unknown): void {
    if (!unavailable || this.isExpectedAbsence(code, message)) {
      this.serviceUnavailableMessage = null;
      return;
    }
    this.serviceUnavailableMessage = this.unavailableCopyFor(typeof code === 'string' ? code : null);
  }

  /**
   * The one rule for a failed fetch, shared by both error handlers so they cannot drift apart. It clears
   * the previous result and leaves the failure banner as the only statement:
   *  - `issues` empties: `applySuggestion` emits their offsets straight to the editor, and a list the
   *    panel cannot refresh may no longer match the document.
   *  - `hasDetected` goes false: a failed request is not an answer from the checker.
   *  - `serviceUnavailableMessage` clears, so exactly one banner describes the last thing that happened.
   */
  private applyRequestFailure(): void {
    this.issues = [];
    this.hasDetected = false;
    this.serviceUnavailableMessage = null;
    this.requestErrorMessage = this.requestFailedLabel;
  }

  /**
   * Deliberately NOT gated on {@link canDetect}, unlike {@link detectIssues}: it runs on every mount and
   * chapter switch, so a Hebrew book still asks the server to detect for a feature the UI hides. That is
   * the price of the outage signal. `detectIssues` refuses to run when `!canDetect`, so on a Hebrew book
   * this GET is the only issue fetch, and the only path that can show a Hebrew reader either banner: the
   * `requestErrorMessage` banner when the request fails, and the `serviceUnavailableMessage` banner when
   * the server reports the checker off, unreachable or timed out. Gating it silences both. Gate it only
   * with a redesign of `canDetect` that decides where the outage signal lives.
   */
  loadIssues(): void {
    if (!this.bookId || !this.chapterId) return;

    const key = this.currentRequestKey;
    this.cancelInFlightFetch();
    this.requestErrorMessage = null;
    this.inFlightFetch = this.languageEngineService.getIssues(this.bookId, this.chapterId).subscribe({
      next: (res) => {
        // The guard runs first, before any flag is set or cleared: a stale response must be a complete
        // no-op, not a partial write.
        if (key !== this.currentRequestKey) return;
        this.issues = res.issues;
        this.hasDetected = true;
        this.applyUnavailable(res.languageToolUnavailable, res.languageToolCode, res.languageToolMessage);
      },
      error: () => {
        // Guard first here too: a stale failure must not banner over the current chapter. The latch is
        // already down (this path never raised it, and a context change lowered whatever was up at
        // `cancelInFlightFetch`).
        if (key !== this.currentRequestKey) return;
        this.applyRequestFailure();
      }
    });
  }

  detectIssues(): void {
    if (!this.bookId || !this.chapterId || this.isDetecting || !this.canDetect) return;

    const key = this.currentRequestKey;
    // Supersede any fetch already running for this chapter (the mount GET can still be open when the
    // reader presses Detect, and it writes the same fields). The cancel lowers `isDetecting`, so raise
    // it AFTER the cancel, never before.
    this.cancelInFlightFetch();
    this.isDetecting = true;
    this.requestErrorMessage = null;
    this.inFlightFetch = this.languageEngineService.detectIssues(this.bookId, this.chapterId).subscribe({
      next: (result) => {
        if (key !== this.currentRequestKey) return;
        this.issues = result.issues;
        this.hasDetected = true;
        this.isDetecting = false;
        this.applyUnavailable(
          result.metadata?.['languageToolUnavailable'],
          result.metadata?.['languageToolCode'],
          result.metadata?.['languageToolMessage']
        );
      },
      error: () => {
        // Guard first, THEN lower the latch. The early return does not strand it: the only way to get
        // here stale is a context change, and `ngOnChanges` lowered it at the cancel point.
        if (key !== this.currentRequestKey) return;
        this.isDetecting = false;
        this.applyRequestFailure();
      }
    });
  }

  /**
   * Guarded by the request key like the fetches: `applyRewrite` emits `rewrittenText` as a full-text
   * correction for the open chapter, so chapter A's rewrite landing after a switch to B would overwrite B.
   */
  rewriteText(): void {
    if (!this.bookId || !this.chapterId || this.isRewriting || !this.canRewrite) return;

    const key = this.currentRequestKey;
    this.cancelInFlightRewrite();
    this.isRewriting = true;
    this.inFlightRewrite = this.languageEngineService.rewriteText(this.bookId, this.chapterId).subscribe({
      next: (result) => {
        if (key !== this.currentRequestKey) return;
        this.rewrittenText = result.rewrittenText;
        this.isRewriting = false;
      },
      error: (err) => {
        if (key !== this.currentRequestKey) return;
        console.error('Failed to rewrite text', err);
        this.isRewriting = false;
      }
    });
  }

  applySuggestion(issue: LanguageIssue, suggestion: string): void {
    this.rewriteApplied.emit({
      text: suggestion,
      startOffset: issue.startOffset,
      endOffset: issue.endOffset
    });
  }

  highlightIssue(issue: LanguageIssue): void {
    this.issueHighlighted.emit(issue);
  }

  dismissIssue(index: number): void {
    this.issues = this.issues.filter((_, i) => i !== index);
  }

  applyRewrite(): void {
    if (this.rewrittenText) {
      this.rewriteApplied.emit({ text: this.rewrittenText });
      this.rewrittenText = undefined;
    }
  }

  dismissRewrite(): void {
    this.rewrittenText = undefined;
  }
}
