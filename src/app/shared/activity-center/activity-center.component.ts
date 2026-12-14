import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  HostBinding,
  inject,
  OnDestroy,
} from '@angular/core';
import { AsyncPipe, NgClass } from '@angular/common';
import { RouterLink } from '@angular/router';
import { Subject, combineLatest, timer } from 'rxjs';
import { map, startWith, takeUntil } from 'rxjs/operators';

import {
  JobKind,
  JobRegistryService,
  JobStatus,
  TrackedJob,
  isTerminal,
  showsChunkCounts,
  topLevelJobs,
} from '../../core/services/job-registry.service';
import { AppOverlayService } from '../../core/services/app-overlay.service';
import { formatRelativeTime } from '../../core/utils/relative-time';

// i18n label map (app-level chrome: Hebrew-default).
// DRAFT he - needs native review
// Exported for label-parity unit tests (tests assert LABELS_HE and LABELS_EN have identical key sets).
export const LABELS_HE: Record<string, string> = {
  panelTitle:          'מרכז פעילות',       // DRAFT he - needs native review
  emptyState:          'אין פעילות כרגע',   // DRAFT he - needs native review
  view:                'צפייה',              // DRAFT he - needs native review
  // status pills
  running:        'בריצה',             // DRAFT he - needs native review
  pending:        'ממתין',             // DRAFT he - needs native review
  succeeded:      'הסתיים',            // DRAFT he - needs native review
  failed:         'נכשל',              // DRAFT he - needs native review
  canceled:       'בוטל',             // DRAFT he - needs native review
  // kind labels
  // `summary` is the BOOK-LEVEL build, "Book briefs" / "תקצירי ספר", not the per-chapter pass: its word
  // ('סיכום') here would put the two colliding terms one row apart, the collision the vocabulary exists
  // to remove. Renamed to the stage-2 vocabulary. DRAFT he - w8 native sweep.
  summary:           'תקצירי ספר',     // DRAFT he - needs native review
  review:            'סקירה',          // DRAFT he - needs native review
  proofread:         'הגהה',           // DRAFT he - needs native review
  'style-baseline':  'סגנון כתיבה',    // DRAFT he - needs native review
  'book-proofread':  'הגהת ספר',       // DRAFT he - needs native review
};

export const LABELS_EN: Record<string, string> = {
  panelTitle:          'Activity Center',
  emptyState:          'No activity yet',
  view:                'View',
  // status pills
  running:        'Running',
  pending:        'Pending',
  succeeded:      'Done',
  failed:         'Failed',
  canceled:       'Canceled',
  // kind labels (see the Hebrew map for why `summary` reads "Book briefs")
  summary:           'Book briefs',
  review:            'Review',
  proofread:         'Proofread',
  'style-baseline':  'Writing style',
  'book-proofread':  'Book proofread',
};

/** Per-kind icon glyph (no icon library - pure Unicode/emoji). */
const KIND_ICONS: Record<JobKind, string> = {
  summary:             '📋',
  review:              '🔍',
  proofread:           '✏️',
  // Never 📐, which ANALYSIS_TYPE_ICONS gives LinguisticAnalysis: the combined kind+type glyph set must
  // be unique (pinned by the spec), or two rows look identical. The one exception is the `proofread`
  // kind, which shares ✏️ with the `Proofread` type on purpose as the fallback.
  'style-baseline':    '🎨',
  'book-proofread':    '📖',
};

/**
 * Per-`analysisType` row glyph. Every chapter or scene analysis rides the SINGLE `proofread` job kind,
 * so the kind alone would put a proofreading pencil on a Summarize run. The row title resolves on the
 * same discriminator (`titleForJob`), so title and icon agree.
 *
 * A type absent from this map falls back to the kind icon, which for a chapter run is the `proofread`
 * kind's ✏️, the `Proofread` type's own glyph; the spec fails on a type in `ANALYSIS_TYPE_LABELS` that
 * has no entry here, so give a new type its own glyph.
 */
const ANALYSIS_TYPE_ICONS: Record<string, string> = {
  Proofread:          '✏️',
  LineEdit:           '✂️',
  LinguisticAnalysis: '📐',
  LiteraryAnalysis:   '📚',
  Summarization:      '📝',
  // Custom is unstartable, so no new job wears this glyph; it stays for a Custom row that still appears,
  // which would otherwise fall back to the generic kind icon.
  Custom:             '💬',
};

/** Status pill color class mapping. */
const STATUS_CLASS: Record<JobStatus, string> = {
  running:   'status-running',
  pending:   'status-pending',
  succeeded: 'status-done',
  failed:    'status-failed',
  canceled:  'status-canceled',
};

/**
 * The Activity Center: the ACTIVITY TAB body of the app dock, reading job state from
 * JobRegistryService. App-level chrome, Hebrew-default (RTL).
 *
 * It has no bell, backdrop or shell of its own: the dock owns the launcher (which carries the live job
 * badge), the drawer's edge and slide, and the close control. Do not put a second affordance in the top
 * inline-start corner: that is where the drawer's own header sits.
 *
 * `panelOpen` routes through {@link AppOverlayService} and means "the activity TAB is the one showing".
 * Gating the content on it keeps this tab's rows out of the assistant tab, and the component stays
 * MOUNTED across tab switches so neither tab's state is thrown away by the other.
 *
 * The host `dir` follows the app language. Row titles use the app language too (see {@link rowTitle}).
 * No em-dash in any user-facing string.
 */
@Component({
  selector: 'app-activity-center',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AsyncPipe, NgClass, RouterLink],
  template: `
    <!-- The ACTIVITY TAB BODY of the app dock. No bell, no backdrop, no panel chrome of its own: the
         dock owns the launcher, the drawer shell, the tab strip (which carries this panel's title) and
         the close control. What is left here is the content, rendered only while this tab is the one
         showing, which is what keeps it out of the assistant tab. -->
    @if (panelOpen) {
      <div id="ac-panel" class="ac-panel">
        <div class="ac-panel-body">
          @let jobs = (jobs$ | async) ?? [];
          @if (jobs.length === 0) {
            <div class="ac-empty">{{ label('emptyState') }}</div>
          } @else {
            @for (job of jobs; track job.id) {
              <div class="ac-row" [class]="'ac-row--' + job.status">
                <!-- Kind icon + scope + title -->
                <div class="ac-row-top">
                  <span class="ac-kind-icon" aria-hidden="true">{{ kindIcon(job) }}</span>
                  <span class="ac-scope">{{ job.scopeLabel }}</span>
                  <span class="ac-title">{{ rowTitle(job) }}</span>
                </div>

                <!-- Progress bar: determinate rows carry aria value attrs AND a numeric percent
                     readout (so progress is legible, not just a bar); indeterminate rows omit both
                     (no reliable number yet) so no ambiguous aria-valuenow="null" is emitted.
                     THIRD case (c05): a row whose job is already TERMINAL but never learned a percent
                     (a failed job whose poll errored before any chunk count arrived, a canceled one)
                     is neither. It used to fall into the indeterminate branch and pulse an infinite
                     animation next to its own "Failed" / "Canceled" pill, and announce itself to a
                     screen reader as a live task of unknown size. Such a row is now an inert bar that
                     is not a progressbar at all. Kept identical to the run dialog's
                     .rd-progress-track--ended branch and the in-page indicator's .jpi-track--ended:
                     the three surfaces must agree, which is the whole point of Wave 1d. -->
                @if (job.percent !== null) {
                  <div class="ac-progress-row">
                    <div class="ac-progress-track" role="progressbar"
                      [attr.aria-valuenow]="job.percent"
                      aria-valuemin="0"
                      aria-valuemax="100">
                      <!-- Determinate -->
                      <div class="ac-progress-fill ac-progress-fill--det"
                        [style.width.%]="job.percent"></div>
                    </div>
                    <!-- c04: the compact chunk counts. Same two registry fields the run dialog spells
                         out as a localized sentence and the in-page indicator shows the same way here;
                         "3/10" is language-neutral, which suits this app-level (Hebrew-default) chrome
                         because it needs no per-row book language to render.
                         c02: the decision of WHICH rows get them is the registry's, not this template's.
                         showsChunkCounts is the one predicate all three surfaces ask, and it is false
                         for a row with no chunk shape (a single-shot analysis, a poll before chunking)
                         AND for a review row, whose denominator counts map-reduce windows plus a
                         variable number of reduce passes rather than anything a reader could name. A
                         summary / style-baseline row DOES show counts: its denominator is the book's
                         chapters. See CHUNK_COUNT_KINDS for the per-kind units. -->
                    @if (showsCounts(job)) {
                      <span class="ac-progress-counts" aria-hidden="true">{{ job.completedChunks ?? 0 }}/{{ job.totalChunks }}</span>
                    }
                    <span class="ac-progress-percent" aria-hidden="true">{{ job.percent }}%</span>
                  </div>
                } @else if (isEnded(job.status)) {
                  <!-- Over, and no percent was ever known: inert, and NOT a progressbar. -->
                  <div class="ac-progress-track ac-progress-track--ended" aria-hidden="true"></div>
                } @else {
                  <div class="ac-progress-track" role="progressbar">
                    <!-- Indeterminate animation -->
                    <div class="ac-progress-fill ac-progress-fill--indet"></div>
                  </div>
                }

                <!-- Meta row: time + status pill + view link -->
                <div class="ac-row-meta">
                  <span class="ac-time">{{ relativeTime(job.updatedAt) }}</span>
                  <span class="ac-status-pill" [ngClass]="statusClass(job.status)">
                    {{ label(job.status) }}
                  </span>
                  @if (job.resultRoute) {
                    <a class="ac-view-link" [routerLink]="job.resultRoute" (click)="closePanel()">
                      {{ label('view') }}
                    </a>
                  }
                </div>
              </div>
            }
          }
        </div>
      </div>
    }
  `,
  styleUrl: './activity-center.component.scss',
})
export class ActivityCenterComponent implements OnDestroy {
  private readonly registry = inject(JobRegistryService);
  private readonly overlays = inject(AppOverlayService);
  private readonly cdr = inject(ChangeDetectorRef);

  /** Emits once on destroy to tear down all internal subscriptions. */
  private readonly destroy$ = new Subject<void>();

  /** Mirror of the shared overlay state, so the OnPush template has a plain field to read. */
  private panelOpenState = false;

  constructor() {
    // The open/closed state of this panel is OWNED by AppOverlayService: "showing" means the dock's
    // activity tab is the selected one. It arrives by subscription (the dock, or a sibling tab, can
    // change it) and marks for check.
    this.overlays
      .isTabShowing$('activity')
      .pipe(takeUntil(this.destroy$))
      .subscribe(showing => {
        this.panelOpenState = showing;
        this.cdr.markForCheck();
      });
  }

  /**
   * Whether this panel's content is on screen. Reads the mirrored field; ASSIGNING routes through the
   * shared service, so `panelOpen = true` still works from a template, a spec, or a handler and still
   * cannot put two tabs' content on screen at once.
   */
  get panelOpen(): boolean {
    return this.panelOpenState;
  }

  set panelOpen(open: boolean) {
    if (open) this.overlays.openTab('activity');
    else this.overlays.closeTab('activity');
  }

  /**
   * App-level chrome language, Hebrew-default. Hardcoded because no global i18n service exists.
   */
  private readonly appLang: 'he' | 'en' = 'he';

  /** Dir bound to the host element so the panel follows the app language direction. */
  @HostBinding('attr.dir')
  get dir(): 'rtl' | 'ltr' {
    return this.appLang === 'he' ? 'rtl' : 'ltr';
  }

  /**
   * All tracked jobs, newest-first by updatedAt (the registry stores them oldest-first, in insertion
   * order). A 60s timer re-renders the list after terminal jobs stop emitting, so "לפני X דקות" /
   * "X minutes ago" does not freeze at finalize time.
   *
   * One row per RUN: a whole-book proofread's per-chapter children fold into the run's own row
   * ({@link topLevelJobs}), which carries the run's chapter counts and percent. A child still running
   * under a parent that already ended keeps a row of its own.
   */
  readonly jobs$ = combineLatest([
    this.registry.jobs$,
    timer(60_000, 60_000).pipe(startWith(0), takeUntil(this.destroy$)),
  ]).pipe(
    map(([jobs]) => topLevelJobs(jobs).sort((a, b) => {
      const timeDiff = Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      // Secondary tiebreak by id for stable order when timestamps are equal.
      return timeDiff !== 0 ? timeDiff : a.id.localeCompare(b.id);
    })),
  );

  // The live job COUNT is not read here: it belongs to the dock's launcher (and to the activity tab
  // while the drawer is open), the affordance the author sees while this panel is closed. See
  // `AppDockComponent.activeCount$`.

  /**
   * Dismiss this tab's panel (a row's "view" link navigates, so it closes the dock behind itself).
   *
   * Guarded by the service against a stale close: if the author has already switched to the assistant
   * tab, this does nothing rather than closing the drawer out from under them.
   */
  closePanel(): void {
    this.overlays.closeTab('activity');
  }

  // Escape is handled ONCE, by the dock that owns the drawer. A second document-level handler here
  // would race the dock's for the same gesture and close the same surface twice.

  /** Resolve localized label from the app-language map. */
  label(key: string): string {
    const map = this.appLang === 'he' ? LABELS_HE : LABELS_EN;
    return map[key] ?? key;
  }

  /**
   * Per-row title in the APP language (titleHe vs titleEn): this is app-level chrome and has no
   * reliable per-row book language. An empty title falls back to the other language.
   */
  rowTitle(job: TrackedJob): string {
    if (this.appLang === 'he') {
      return job.titleHe || job.titleEn;
    }
    return job.titleEn || job.titleHe;
  }

  /**
   * The glyph for one row: per ANALYSIS TYPE first, falling back to the job kind. Takes the whole job
   * because the kind alone cannot name a chapter run (every analysis type shares the `proofread` kind);
   * the row title uses the same discriminator.
   */
  kindIcon(job: Pick<TrackedJob, 'kind' | 'analysisType'>): string {
    if (job.analysisType) {
      const byType = ANALYSIS_TYPE_ICONS[job.analysisType];
      if (byType) return byType;
    }
    return KIND_ICONS[job.kind] ?? '⚙️';
  }

  statusClass(status: JobStatus): string {
    return STATUS_CLASS[status] ?? '';
  }

  /**
   * Whether a row's job is over, by the registry's own `isTerminal`, so "over" means what it means
   * everywhere else. Only the progress bar reads this: a terminal row with a null percent must not
   * render the pulsing indeterminate treatment.
   */
  isEnded(status: JobStatus): boolean {
    return isTerminal(status);
  }

  /**
   * Whether this row may render the bare `completed/total` pair. Delegates to the registry's
   * {@link showsChunkCounts} rather than re-testing `totalChunks !== null` here, so the Activity Center,
   * the in-page indicator and the run dialog cannot disagree about which KINDS show counts.
   */
  showsCounts(job: TrackedJob): boolean {
    return showsChunkCounts(job);
  }

  relativeTime(isoUtc: string | null | undefined): string {
    return formatRelativeTime(isoUtc, this.appLang);
  }

  ngOnDestroy(): void {
    // Unsubscribe FIRST, so releasing the tab below cannot call markForCheck on a view that is on its
    // way out.
    this.destroy$.next();
    this.destroy$.complete();
    // A destroyed tab body must not leave the app believing this tab is still showing. Scoped to THIS
    // tab, so tearing it down while the author is reading the assistant tab closes nothing.
    this.overlays.closeTab('activity');
  }
}
