import { Component, OnDestroy, OnInit } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { BookService } from '../../core/services/book.service';
import { JobRegistryService } from '../../core/services/job-registry.service';
import { BookDto } from '../../core/models/book';
import { formatRelativeTime } from '../../core/utils/relative-time';
import { guidesString } from '../../core/i18n/guides-strings';
import { feedbackString } from '../../core/i18n/feedback-strings';
import { FeedbackAvailabilityService } from '../../core/services/feedback-availability.service';
import { StageSpineComponent } from '../../shared/stage-spine/stage-spine.component';
import { EXPORT_SURFACE_AVAILABLE, StageSpineSignals, emptyStageSpineSignals } from '../../shared/stage-spine/stage-spine.model';
import { clearCollapseState } from '../../shared/collapsible-section/collapse-store';
import { clearOrientationState } from '../book-dashboard/orientation-store';

/**
 * `spineSignalsFor`'s fallback for a row not yet in the map (the race between the list rendering and
 * `rebuildSpineSignals` landing). One frozen instance shared by every such row: a factory call there
 * would hand the spine a NEW object identity on every change-detection tick and re-run
 * `deriveStageSpine` continuously.
 */
const EMPTY_SPINE_SIGNALS: Readonly<StageSpineSignals> = Object.freeze(emptyStageSpineSignals());

/**
 * Every bookId whose membership differs between two snapshots of a running-job set, added into
 * `into` (a shared accumulator, so the briefs diff and the review diff land in one set together).
 */
function collectChangedIds(previous: ReadonlySet<string>, next: ReadonlySet<string>, into: Set<string>): void {
  for (const id of previous) if (!next.has(id)) into.add(id);
  for (const id of next) if (!previous.has(id)) into.add(id);
}

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [RouterLink, FormsModule, StageSpineComponent],
  template: `
    <div class="dashboard" [attr.dir]="dir">
      <header class="dash-header">
        <h1>Pagedraft</h1>
        <div class="dash-header-actions">
          <!-- Chatbot phase A.2 / c1: the guides are a real page now, so the books list - the route the
               app lands on - says so out loud rather than leaving them to be discovered through the
               assistant's citations. The dock carries the same link on every other route. -->
          <a class="dash-help-link" routerLink="/help" [queryParams]="{ lang: langKey }" [attr.aria-label]="helpAria">{{ helpLabel }}</a>
          <!-- e2: the OWNER's triage view. Rendered only when the deployment actually serves it, because
               the route is gated by the same flag and an ungated link would fall through the wildcard
               back to this very page - a link that silently does nothing. No lang query parameter,
               unlike the guides link beside it: the triage view has no language toggle to carry. -->
          @if (feedbackAvailable) {
            <a class="dash-help-link dash-feedback-link" routerLink="/feedback" [attr.aria-label]="feedbackAria">{{ feedbackLabel }}</a>
          }
          @if (!showCreateForm) {
            <button class="pd-btn pd-btn-primary" (click)="showCreateForm = true">{{ label('newBook') }}</button>
          }
        </div>
      </header>
      @if (showCreateForm) {
        <div class="create-form">
          <h2>{{ label('newBook') }}</h2>
          <div class="field">
            <label for="new-book-title">{{ label('titleField') }}</label>
            <input id="new-book-title" type="text" [(ngModel)]="newBookTitle" [placeholder]="label('untitled')" />
          </div>
          <div class="field">
            <label for="new-book-language">{{ label('languageField') }}</label>
            <select id="new-book-language" [(ngModel)]="newBookLanguage">
              <option value="he">{{ label('optionHebrew') }}</option>
              <option value="en">{{ label('optionEnglish') }}</option>
            </select>
          </div>
          <div class="form-actions">
            <button type="button" class="pd-btn pd-btn-ghost" (click)="cancelCreate()">{{ label('cancel') }}</button>
            <button type="button" class="pd-btn pd-btn-primary" (click)="submitCreate()" [disabled]="creating">{{ creating ? label('creating') : label('create') }}</button>
          </div>
        </div>
      }
      <ul class="book-list">
        @for (b of books; track b.id) {
          <li>
            <div class="book-main">
              <a [routerLink]="['/books', b.id]">{{ b.title }}</a>
              <span class="meta">{{ b.author || label('noAuthor') }} &middot; {{ relativeTime(b.updatedAt, b.language) }}</span>
            </div>
            <!-- Wave 3 / w3: the COMPACT spine, one per book. Everything it renders comes from the single
                 books-list response this page already made plus the in-memory job registry; there is no
                 per-row request, and where a stage cannot be computed from that it says so rather than
                 fetching. Language follows THE BOOK, exactly as the title and timestamp above it do. -->
            <app-stage-spine
              density="compact"
              [bookLanguage]="b.language"
              [signals]="spineSignalsFor(b)">
            </app-stage-spine>
            <div class="book-actions">
              <button type="button" class="pd-btn pd-btn-ghost" (click)="openBook(b.id)">{{ label('open') }}</button>
              <button type="button" class="pd-btn pd-btn-ghost" (click)="goToImport(b.id)">{{ label('importDocx') }}</button>
              <button type="button" class="pd-btn pd-btn-ghost btn-delete" (click)="deleteBook(b)" [disabled]="deletingId === b.id">{{ label('delete') }}</button>
            </div>
          </li>
        } @empty {
          <li class="pd-empty">{{ label('empty') }}</li>
        }
      </ul>
    </div>
  `,
  styles: [`
    .dashboard {
      padding: var(--pd-space-7);
      max-inline-size: 800px;
      margin-inline: auto;
    }
    /* c09: the SAME header idiom the guides index already uses (help-index.component.ts) - wrap plus a
       gap, and at the narrow breakpoint the wrapped lines align to the start rather than being centred
       against each other. e2 made this a three-item row (guides + feedback + the create button) beside
       the title, and with no wrap the row simply ran off the edge: at 300px the Hebrew button sat at
       x=-46 clipped to "ספר ח", and the English row overflowed its header box by 96px. Wrapping is what
       every other header on this app does; nothing here is invented for this page. */
    .dash-header {
      display: flex;
      flex-wrap: wrap;
      gap: var(--pd-space-4);
      justify-content: space-between;
      align-items: center;
      margin-block-end: var(--pd-space-7);
    }
    .dash-header h1 {
      margin: 0;
      font-size: var(--pd-text-h3);
      color: var(--pd-neutral-900);
    }
    /* The actions row wraps on its own too: once the header has wrapped, this group is alone on its line
       and must still be able to break when three items no longer fit that line. */
    .dash-header-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--pd-space-5);
    }
    .dash-help-link {
      color: var(--pd-text-link);
      text-decoration: none;
      font-size: var(--pd-text-body-sm);
    }
    .dash-help-link:hover { text-decoration: underline; }
    .dash-help-link:focus-visible {
      outline: none;
      box-shadow: var(--pd-ring);
      border-radius: var(--pd-radius-sm);
    }
    .book-list {
      list-style: none;
      padding: 0;
      margin: 0;
    }
    .book-list li {
      padding: var(--pd-space-4) var(--pd-space-3);
      border-block-end: 1px solid var(--pd-divider);
      display: flex;
      flex-direction: column;
      gap: var(--pd-space-2);
    }
    .book-main a {
      font-weight: var(--pd-weight-medium);
      text-decoration: none;
      color: var(--pd-text);
    }
    .book-main a:hover { text-decoration: underline; }
    .meta {
      font-size: var(--pd-text-body-sm);
      color: var(--pd-text-secondary);
      display: block;
      margin-block-start: var(--pd-space-1);
    }
    .book-actions {
      display: flex;
      gap: var(--pd-space-3);
      flex-wrap: wrap;
    }
    /* The compact spine is advisory chrome inside the row: it never competes with the row's own actions
       for width, and it carries its own [dir] because it follows the BOOK rather than this page. */
    .book-list li app-stage-spine {
      display: block;
      max-inline-size: 100%;
    }
    .btn-delete {
      color: var(--pd-cut);
      border-color: var(--pd-cut-border);
    }
    .btn-delete:hover:not(:disabled) {
      background: var(--pd-cut-bg);
    }
    .create-form {
      background: var(--pd-surface-sunken);
      border: 1px solid var(--pd-border);
      border-radius: var(--pd-radius-lg);
      padding: var(--pd-space-6);
      margin-block-end: var(--pd-space-7);
      max-inline-size: 400px;
    }
    .create-form h2 {
      margin: 0 0 var(--pd-space-5) 0;
      font-size: var(--pd-text-h5);
    }
    .create-form .field {
      margin-block-end: var(--pd-space-4);
    }
    .create-form label {
      display: block;
      font-size: var(--pd-text-body-sm);
      font-weight: var(--pd-weight-medium);
      margin-block-end: var(--pd-space-2);
      color: var(--pd-text);
    }
    .create-form input,
    .create-form select {
      width: 100%;
      padding: var(--pd-space-3) var(--pd-space-4);
      border: 1px solid var(--pd-border-strong);
      border-radius: var(--pd-radius-md);
      font-family: var(--pd-font-ui);
      font-size: var(--pd-text-body);
      color: var(--pd-text);
      background: var(--pd-surface);
    }
    .create-form select { cursor: pointer; }
    .create-form .form-actions {
      display: flex;
      gap: var(--pd-space-3);
      margin-block-start: var(--pd-space-5);
    }
    /* Narrow: once the header has wrapped, the actions belong UNDER the title, aligned to the same edge
       it starts from, rather than centred against a line they no longer share. Same breakpoint and same
       rule as the guides index header (help-index.component.ts). */
    @media (max-width: 520px) {
      .dashboard { padding: var(--pd-space-5); }
      .dash-header { align-items: flex-start; }
    }
  `]
})
export class DashboardComponent implements OnInit, OnDestroy {
  books: BookDto[] = [];
  showCreateForm = false;
  newBookTitle = '';
  newBookLanguage = 'he';
  creating = false;
  deletingId: string | null = null;

  /**
   * Dashboard chrome is always Hebrew-first; no per-book language applies here. Not private: the
   * template reads it directly on the guides link so that link's URL names the same language its
   * label is drawn in, matching the dock's `[queryParams]="{ lang: lang }"`.
   */
  get langKey(): 'he' | 'en' {
    return 'he';
  }

  get dir(): 'rtl' | 'ltr' {
    return this.langKey === 'he' ? 'rtl' : 'ltr';
  }

  /** Localized static chrome label. DRAFT Hebrew - flag for native-speaker review before sign-off. */
  label(key: string): string {
    const he: Record<string, string> = {
      newBook: 'ספר חדש',
      titleField: 'כותרת',
      untitled: 'ללא כותרת',
      languageField: 'שפה',
      optionHebrew: 'עברית',
      optionEnglish: 'אנגלית',
      cancel: 'ביטול',
      create: 'יצירה',
      creating: 'יוצר...',
      noAuthor: 'ללא מחבר',
      open: 'פתיחה',
      importDocx: 'ייבוא DOCX',
      delete: 'מחיקה',
      empty: 'אין ספרים. צרו ספר חדש כדי להתחיל.',
    };
    const en: Record<string, string> = {
      newBook: 'New book',
      titleField: 'Title',
      untitled: 'Untitled',
      languageField: 'Language',
      optionHebrew: 'Hebrew',
      optionEnglish: 'English',
      cancel: 'Cancel',
      create: 'Create',
      creating: 'Creating...',
      noAuthor: 'No author',
      open: 'Open',
      importDocx: 'Import DOCX',
      delete: 'Delete',
      empty: 'No books. Create one to get started.',
    };
    const map = this.langKey === 'he' ? he : en;
    return map[key] ?? key;
  }

  /** Localized delete confirm message (includes the book title). */
  private deleteConfirmMessage(title: string): string {
    if (this.langKey === 'he') {
      return `למחוק את "${title}"? פעולה זו אינה הפיכה.`;
    }
    return `Delete "${title}"? This cannot be undone.`;
  }

  relativeTime(iso: string | null | undefined, lang?: string): string {
    return formatRelativeTime(iso, lang === 'he' ? 'he' : 'en');
  }

  /**
   * The guides link's text and accessible name, read from `guides-strings` rather than added
   * to this component's own label map: the affordance is named by the surface it opens, so the books
   * list and the dock cannot end up calling the same page two different things.
   */
  get helpLabel(): string {
    return guidesString(this.langKey, 'helpLink');
  }

  get helpAria(): string {
    return guidesString(this.langKey, 'helpLinkAria');
  }

  // The feedback entry is guarded because `/feedback` is a `canMatch` route: with the flag off the URL
  // falls through the wildcard to `/books`, so an unconditional link would reload this very page. This
  // flag and the guard's both come from `FeedbackAvailabilityService`, so they agree on its meaning;
  // this one is the CACHED read and can trail the guard's live one by one stale read, at the cost of a
  // wasted click (see that service).

  /** Whether this deployment serves the triage view. False until the read lands, so nothing flashes. */
  feedbackAvailable = false;

  /** Named by the surface it opens, from the feedback strings rather than this component's label map. */
  get feedbackLabel(): string {
    return feedbackString(this.langKey, 'entryLink');
  }

  get feedbackAria(): string {
    return feedbackString(this.langKey, 'entryLinkAria');
  }

  // The compact stage spine, one per book row, makes NO per-row request: the page makes `GET /api/books`
  // and the once-per-session `GET /api/feedback/availability` probe only. The books payload's
  // `chapterCount` and `chaptersWithTextCount` are the whole of stage 1 and, for a book with no
  // chapters, the `blocked` on the stages that need one. Briefs and review are not on it, so they render
  // "not known here": showing less is the rule, guessing and fetching are both ruled out.
  //
  // The JOB REGISTRY (in memory, no request) can only raise a row to "running", never claim it idle.
  // Never call `reattach` from this page: it fans out several status reads per book.

  /** Signals per book id, rebuilt only when the list or the set of running jobs changes. */
  private spineSignals = new Map<string, StageSpineSignals>();
  /**
   * Book ids with a build in flight right now, PER KIND. Two sets rather than one "something is running"
   * flag on purpose: a briefs build and a review build are different stages, and lighting both from one
   * flag would claim a stage is running that is not.
   */
  private runningBriefs = new Set<string>();
  private runningReview = new Set<string>();
  private jobsSub: Subscription | null = null;
  private availabilitySub: Subscription | null = null;

  constructor(
    private bookService: BookService,
    private router: Router,
    private jobRegistry: JobRegistryService,
    private feedbackAvailability: FeedbackAvailabilityService,
  ) {}

  ngOnInit(): void {
    // `once()`, never `read()`: one read per session, shared with every later mount of this page, pinned
    // by the "probes availability ONCE across a destroy-and-remount" spec. It fails closed: a failed
    // read arrives as a `false` next value, never as an error notification, which is why there is no
    // error arm (see `FeedbackAvailabilityService.probe`).
    this.availabilitySub = this.feedbackAvailability.once().subscribe(available => {
      this.feedbackAvailable = available;
    });
    this.bookService.getAll().subscribe(list => {
      this.books = list;
      // The list itself changed (rows added/removed/reordered): every row's signals are candidates.
      this.rebuildSpineSignals();
    });
    // No request: activeJobs$ is the registry's in-memory view-model of jobs already being tracked.
    this.jobsSub = this.jobRegistry.activeJobs$.subscribe(jobs => {
      const briefs = new Set<string>();
      const review = new Set<string>();
      for (const job of jobs) {
        if (job.kind === 'summary') briefs.add(job.bookId);
        if (job.kind === 'review') review.add(job.bookId);
      }
      // The registry emits on every job tick, and most emissions change nothing for most books. Rebuild
      // only the bookIds whose running-set membership moved, so an unrelated book's spine keeps the same
      // signals object and does not re-derive.
      const affected = new Set<string>();
      collectChangedIds(this.runningBriefs, briefs, affected);
      collectChangedIds(this.runningReview, review, affected);
      this.runningBriefs = briefs;
      this.runningReview = review;
      if (affected.size > 0) this.rebuildSpineSignals(affected);
    });
  }

  ngOnDestroy(): void {
    this.jobsSub?.unsubscribe();
    this.jobsSub = null;
    // Unsubscribing does NOT cancel the availability request: the cache holds it with `refCount: false`
    // precisely so a page destroyed mid-read does not make the next mount ask again.
    this.availabilitySub?.unsubscribe();
    this.availabilitySub = null;
  }

  /**
   * Rebuild the given rows' signals (every row when `bookIds` is omitted, which is right for a books-list
   * change). Held in a MAP rather than assembled in the template getter, so a row hands the spine a STABLE
   * object identity across change-detection ticks instead of a fresh one that would re-run the derivation
   * continuously, and an untouched row keeps its EXISTING object reference.
   *
   * A SCOPED rebuild carries the previous map forward (that is the point); a FULL one starts empty, so a
   * book that has left the list - deleted, or absent from a reloaded list - takes its entry with it rather
   * than being retained for an id that can never be rendered again.
   */
  private rebuildSpineSignals(bookIds?: ReadonlySet<string>): void {
    const next = bookIds
      ? new Map<string, StageSpineSignals>(this.spineSignals)
      : new Map<string, StageSpineSignals>();
    const ids = bookIds ?? new Set(this.books.map(b => b.id));
    for (const id of ids) {
      const b = this.books.find(x => x.id === id);
      if (!b) {
        next.delete(id);
        continue;
      }
      next.set(b.id, {
        // No chapter list on this surface, and none is fetched: stage 4 makes no claim at all.
        chapters: null,
        chapterCount: b.chapterCount,
        chaptersWithText: b.chaptersWithTextCount,
        // STAGE 5 IS NOT KNOWN HERE, by decision. Export readiness means "could the exporter render a
        // document", a parse of every chapter's stored SFDT, not a SQL count like the two above; on this
        // payload it would turn one metadata query into a full read of every manuscript. The count is on
        // the BOOK payload only (`BookDetailDto.exportableChapterCount`). Never derive it from
        // `chaptersWithTextCount`: a book with word counts and no saved document would read `ready` here
        // and answer 409 at the endpoint.
        chaptersExportable: null,
        // The two book-level statuses are not on this payload and are not worth a request per row.
        summary: null,
        review: null,
        // The registry can only raise these, never lower them: see the note above.
        summaryRunning: this.runningBriefs.has(b.id),
        reviewRunning: this.runningReview.has(b.id),
        exportSurfaceAvailable: EXPORT_SURFACE_AVAILABLE,
      });
    }
    this.spineSignals = next;
  }

  /** This row's spine signals. Never null once the list has landed; an empty fallback keeps a race safe. */
  spineSignalsFor(book: BookDto): StageSpineSignals {
    // The SHARED frozen instance, never a factory call: a fresh object on every change-detection tick
    // would make a race-window row re-derive its spine continuously.
    return this.spineSignals.get(book.id) ?? EMPTY_SPINE_SIGNALS;
  }

  cancelCreate(): void {
    this.showCreateForm = false;
    this.newBookTitle = '';
    this.newBookLanguage = 'he';
  }

  submitCreate(): void {
    const title = (this.newBookTitle?.trim()) || this.label('untitled');
    this.creating = true;
    this.bookService.create(title, null, this.newBookLanguage).subscribe({
      next: b => {
        this.creating = false;
        this.cancelCreate();
        this.router.navigate(['/books', b.id]);
      },
      error: () => { this.creating = false; }
    });
  }

  openBook(bookId: string): void {
    this.router.navigate(['/books', bookId]);
  }

  goToImport(bookId: string): void {
    this.router.navigate(['/books', bookId, 'import']);
  }

  deleteBook(book: BookDto): void {
    if (!confirm(this.deleteConfirmMessage(book.title))) return;
    this.deletingId = book.id;
    this.bookService.delete(book.id).subscribe({
      next: () => {
        this.books = this.books.filter(b => b.id !== book.id);
        this.rebuildSpineSignals();
        this.deletingId = null;
        // The collapse map is keyed per book id and nothing else ever removes a row, so a deleted
        // book's row would otherwise linger in localStorage forever.
        clearCollapseState(book.id);
        // The first-run orientation flag is keyed the same way.
        clearOrientationState(book.id);
      },
      error: () => { this.deletingId = null; }
    });
  }
}
