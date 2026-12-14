/**
 * BookDashboardComponent host spec. Verifies the dashboard renders the book-scoped status rows and wires
 * the summary-terminal -> review-refresh relationship (a summary terminal also refreshes review status).
 *
 * The hosted rows inject BookSummaryService / BookReviewService / AnalysisProgressService. Those MUST be
 * provided here or the children fail to construct with a NullInjectorError.
 */
import { SimpleChange } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture, TestBed, fakeAsync, flush, tick } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { BehaviorSubject, NEVER, Observable, Subject, of } from 'rxjs';
import { BookProfileDto } from '../../core/models/book';
import {
  BookDashboardComponent,
  DASHBOARD_LABELS_EN,
  DASHBOARD_LABELS_HE,
  DashboardLabelKey,
} from './book-dashboard.component';
import { BookReviewStatusRowComponent } from './book-review-status-row.component';
import { BookProofreadStatusRowComponent } from './book-proofread-status-row.component';
import { BookReviewStatusDto, ChapterAnchor } from '../../core/models/book-review';
import { BookSummaryStatusDto } from '../../core/models/book-summary';
import { BookService } from '../../core/services/book.service';
import { BookSummaryService } from '../../core/services/book-summary.service';
import { BookReviewService } from '../../core/services/book-review.service';
import { AnalysisProgressService } from '../../core/services/analysis-progress.service';
import { ChapterSummaryService } from '../../core/services/chapter-summary.service';
import { CharacterRegisterService } from '../../core/services/character-register.service';
import { JobRegistryService, TrackedJob } from '../../core/services/job-registry.service';
import { BookSurfaceFocusService } from '../../core/services/book-surface-focus.service';
import { GuidesService } from '../../core/services/guides.service';
import { orientationStorageKey } from './orientation-store';
import { stageGuideLink } from '../../shared/stage-spine/stage-guide';
import { EMPTY_CHUNK_CLOCK } from '../../core/utils/chunk-eta';
import { AiTierService } from '../../core/services/ai-tier.service';
import { StyleBaselineService } from '../../core/services/style-baseline.service';
import { BookProofreadService } from '../../core/services/book-proofread.service';
import { TierToggleComponent } from '../../shared/tier-toggle/tier-toggle.component';
import { AppOverlayService } from '../../core/services/app-overlay.service';
import { SHOW_POINTER_STRINGS_EN, SHOW_POINTER_STRINGS_HE } from '../../core/i18n/show-pointer-strings';

describe('BookDashboardComponent (wb3-c01 host)', () => {
  let component: BookDashboardComponent;
  let fixture: ComponentFixture<BookDashboardComponent>;
  // The hosted status rows publish their build to the registry. Spy so the real (root) registry is not
  // pulled in and the row->registry publish can be asserted when a build is driven through the host.
  let jobRegistrySpy: jasmine.SpyObj<JobRegistryService>;
  /** The review build the registry reports for this book; the handle the registry-driven specs drive. */
  let reviewJob$: BehaviorSubject<TrackedJob | null>;

  beforeEach(async () => {
    // `activeJobs$` is read by the dashboard itself (the spine's stage-4 running marks), so the spy must
    // carry it or every spec dies on `.subscribe of undefined`.
    // `jobs$`: the hosted briefs row injects the shared profile continuation, which watches the registry
    // for briefs builds reaching their terminal, so the profile gets built with nothing mounted to see it.
    // `jobByKindForBook$`: the dashboard watches this book's REVIEW build, so a build that finishes while
    // the status row is unmounted still refreshes the ledger.
    reviewJob$ = new BehaviorSubject<TrackedJob | null>(null);
    jobRegistrySpy = jasmine.createSpyObj<JobRegistryService>(
      'JobRegistryService',
      { track: undefined, jobByKindForBook$: reviewJob$.asObservable() },
      { activeJobs$: of([]), jobs$: of([]) },
    );
    await TestBed.configureTestingModule({
      imports: [BookDashboardComponent],
      providers: [
        // The first-run orientation panel reads guides through GuidesService, which injects HttpClient.
        // Stubbed in EVERY TestBed in this file, not only those that render the panel: a missing
        // provider names the transitive dep (HttpClient), not the component that introduced it.
        { provide: GuidesService, useValue: { get: () => NEVER, list: () => NEVER } },
        { provide: JobRegistryService, useValue: jobRegistrySpy },
        {
          provide: BookService,
          // Spies so individual tests can re-stub getProfile (e.g. to return a loaded profile).
          // Default getProfile returns NEVER: no profile, so the profile section stays collapsed while
          // the relocated status rows still render.
          useValue: jasmine.createSpyObj('BookService', {
            getProfile: NEVER,
            refreshProfile: NEVER,
            // The hosted chapter-summaries child fetches the chapter list on init.
            getById: NEVER,
          }),
        },
        // Transitive deps of the hosted status-row children (NullInjector guard).
        // Transitive dep of the hosted writing-style row.
        { provide: StyleBaselineService, useValue: { getStyleBaselineStatus: () => NEVER, buildStyleBaseline: () => NEVER } },
        // Transitive dep of the hosted whole-book proofread row (NullInjector guard).
        { provide: BookProofreadService, useValue: { getStatus: () => NEVER, start: () => NEVER, cancel: () => NEVER } },
        {
          provide: BookSummaryService,
          useValue: {
            getBookSummaryStatus: () => NEVER,
            buildBookSummary: () => NEVER,
          },
        },
        {
          provide: BookReviewService,
          useValue: {
            getReviewStatus: () => NEVER,
            buildReview: () => NEVER,
            getReviewProgress: () => NEVER,
            // The hosted findings panel fetches findings when mounted (review ready/stale).
            getReviewFindings: () => NEVER,
            patchFindingStatus: () => NEVER,
          },
        },
        {
          provide: AnalysisProgressService,
          useValue: {
          pollBookSummaryProgress: () => NEVER,
          },
        },
        // Transitive dep of the hosted chapter-summaries child (NullInjector guard).
        {
          provide: ChapterSummaryService,
          useValue: {
            getChapterSummary: () => NEVER,
            updateChapterSummary: () => NEVER,
            rederiveChapterSummary: () => NEVER,
          },
        },
        // Transitive dep of the hosted character-register child (NullInjector guard): the register
        // fetches on init, so without this stub EVERY test in this suite fails with "No provider for
        // HttpClient".
        {
          provide: CharacterRegisterService,
          useValue: {
            getRegister: () => NEVER,
            applyEdits: () => NEVER,
          },
        },
        // Transitive dep of the hosted tier toggles: the book-default row at the foot of the dashboard AND
        // the one inside the hosted review status row (NullInjector guard). Without this every test in
        // this suite fails with "No provider for HttpClient".
        {
          provide: AiTierService,
          useValue: {
            // `watch` is the shared per-book answer channel: the toggle subscribes on every mount, so a
            // stub without it fails this suite with a TypeError from a grandchild.
            watch: () => NEVER,
            refresh: () => NEVER,
            get: () => NEVER,
            setTask: () => NEVER,
            setBookDefault: () => NEVER,
            clearTask: () => NEVER,
          },
        },
      ],
    }).compileComponents();

    // The collapse directive persists per book in localStorage and Karma shares one origin across the
    // run, so a folded section would leak into later tests and other suites. Cleared before AND after
    // each case.
    localStorage.removeItem('pd:dashboard-collapse:book-1');

    fixture = TestBed.createComponent(BookDashboardComponent);
    component = fixture.componentInstance;
    component.bookId = 'book-1';
    component.bookLanguage = 'he';
    fixture.detectChanges();
  });

  afterEach(() => {
    localStorage.removeItem('pd:dashboard-collapse:book-1');
    localStorage.removeItem('pd:dashboard-collapse:book-2');
  });

  /**
   * Opens a collapsible section by clicking its real header button, the way a reader does. Drives the
   * DOM rather than setting the child's `collapsed` field, so a change that breaks the toggle breaks
   * these tests too. Needed for the sections that default to collapsed (the two long content lists).
   */
  function expandSection(sectionId: string): void {
    const toggle = fixture.debugElement.query(By.css(`[data-testid="collapse-toggle-${sectionId}"]`));
    expect(toggle).withContext(`no collapse toggle for section "${sectionId}"`).not.toBeNull();
    (toggle.nativeElement as HTMLButtonElement).click();
    fixture.detectChanges();
  }

  /**
   * The header (title plus a non-shrinking action cluster: "How this works", "Export") must fit inside
   * the 300px minimum panel width without overflowing its own container. In English the two labels
   * measure about 211px of the 257px content width, so without `flex-wrap` on the header and on the
   * cluster the Export button is drawn past the panel. English is the case that fails and is asserted
   * first; Hebrew labels are shorter and pass either way, so Hebrew is the mirror.
   *
   * Measures real layout (Karma runs Chrome and the TestBed applies the component's own styles) rather
   * than the CSS property, because what matters is that nothing lands outside the box.
   */
  describe('the 300px header layout contract (brief section 2.6)', () => {
    /**
     * The host is 257px, not 300px: 300 is the PANEL width, and its own padding (about 21px a side)
     * leaves 257px for `.book-dashboard`. A 300px host tests a width the component never gets, and
     * the buttons and a title fit in 300 but not in 257, which is the band the overflow lives in.
     */
    const PANEL_MIN_CONTENT_WIDTH = '257px';

    function headerAt300(lang: string): HTMLElement {
      const host = fixture.nativeElement as HTMLElement;
      host.style.width = PANEL_MIN_CONTENT_WIDTH;
      host.style.boxSizing = 'border-box';
      component.bookLanguage = lang;
      component.bookTitle = lang === 'en' ? 'c4 EN verification book' : 'ספר בדיקה ארוך למדי';
      fixture.detectChanges();
      return fixture.debugElement.query(By.css('.dashboard-header')).nativeElement as HTMLElement;
    }

    function assertInside(header: HTMLElement, testid: string, lang: string): void {
      const el = fixture.debugElement.query(By.css(`[data-testid="${testid}"]`)).nativeElement as HTMLElement;
      const box = el.getBoundingClientRect();
      const bounds = header.getBoundingClientRect();
      expect(box.width).withContext(`${lang} ${testid} has no width`).toBeGreaterThan(8);
      expect(box.left).withContext(`${lang} ${testid} starts before the header`).toBeGreaterThanOrEqual(bounds.left - 0.5);
      expect(box.right).withContext(`${lang} ${testid} runs past the header`).toBeLessThanOrEqual(bounds.right + 0.5);
    }

    (['en', 'he'] as const).forEach(lang => {
      it(`keeps the whole header inside 300px in ${lang}, with both actions drawn in the panel`, () => {
        const header = headerAt300(lang);

        expect(header.scrollWidth)
          .withContext(`${lang} header overflows its own container`)
          .toBeLessThanOrEqual(header.clientWidth + 0.5);

        assertInside(header, 'dashboard-orientation-btn', lang);
        assertInside(header, 'dashboard-export-btn', lang);
      });
    });
  });

  it('constructs the dashboard and its hosted status-row children without a NullInjector error', () => {
    expect(component).toBeTruthy();
    expect(fixture.debugElement.query(By.css('app-book-summary-status-row'))).not.toBeNull();
    expect(fixture.debugElement.query(By.css('app-book-review-status-row'))).not.toBeNull();
  });

  /**
   * The per-edit-type tier decision lives on each run surface. The dashboard keeps one compact
   * book-DEFAULT toggle at the FOOT of the page, which only seeds the types nobody has decided.
   */
  it('no longer renders the old central model-tier control', () => {
    expect(fixture.debugElement.query(By.css('app-book-ai-tier'))).toBeNull();
    expect(fixture.debugElement.query(By.css('.book-ai-tier-card'))).toBeNull();
  });

  it('renders exactly one book-default tier toggle, in book scope, at the foot of the page', () => {
    const toggles = fixture.debugElement.queryAll(By.css('.book-dashboard > .book-tier-default-card app-tier-toggle'));
    expect(toggles.length).toBe(1);
    expect(toggles[0].componentInstance.scope).toBe('book');
    expect(toggles[0].componentInstance.bookId).toBe('book-1');
    expect(toggles[0].componentInstance.bookLanguage).toBe('he');

    // Foot of the page, not the hero position: the status rows come first.
    const sections = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('.book-dashboard > section')
    );
    expect(sections[sections.length - 1].classList).toContain('book-tier-default-card');
  });

  /**
   * The register is BOOK-scoped, so it mounts on the book-level page, not in the per-chapter editor. It
   * must render OUTSIDE the profile guard: the default BookService stub returns NEVER for getProfile, so
   * `profile` is null, which is the case a book with no profile hits.
   */
  it('mounts the book-scoped character register, outside the profile guard, with the book context', () => {
    // The register is one of the two LONG CONTENT LISTS that default to collapsed, so its body is not in
    // the DOM until opened. The card and its toggle still are: the directive hides content, never the
    // affordance that reveals it.
    expect(component.profile).toBeNull();
    expect(fixture.debugElement.query(By.css('.book-dashboard > .character-register-card'))).not.toBeNull();
    expect(
      fixture.debugElement.query(By.css('[data-testid="collapse-toggle-character-register"]'))
    ).not.toBeNull();

    expandSection('character-register');

    const registers = fixture.debugElement.queryAll(
      By.css('.book-dashboard > .character-register-card app-character-register')
    );
    expect(registers.length).toBe(1);
    expect(registers[0].componentInstance.bookId).toBe('book-1');
    expect(registers[0].componentInstance.bookLanguage).toBe('he');
  });

  it('forwards bookId + bookLanguage to both hosted status rows', () => {
    const summary = fixture.debugElement.query(By.css('app-book-summary-status-row')).componentInstance;
    const review = fixture.debugElement.query(By.css('app-book-review-status-row')).componentInstance;
    expect(summary.bookId).toBe('book-1');
    expect(summary.bookLanguage).toBe('he');
    expect(review.bookId).toBe('book-1');
    expect(review.bookLanguage).toBe('he');
  });

  it('refreshes the review row when the summary row emits summaryTerminal (Phase-2 cross-row behavior)', () => {
    const reviewLoadSpy = spyOn(component.reviewRow!, 'loadBookReviewStatus');
    const summary = fixture.debugElement.query(By.css('app-book-summary-status-row')).componentInstance;

    // A summary build reaching terminal emits this; the host must refresh the review row's gate.
    summary.summaryTerminal.emit();

    expect(reviewLoadSpy).toHaveBeenCalled();
  });

  it('onSummaryTerminal is a safe no-op when the review row is not yet available', () => {
    component.reviewRow = undefined;
    expect(() => component.onSummaryTerminal()).not.toThrow();
  });

  it('does NOT mount the findings panel until the review row reports ready/stale', () => {
    expect(component.showFindings).toBeFalse();
    expect(fixture.debugElement.query(By.css('app-book-review-findings'))).toBeNull();

    component.onReviewStateChange('not-built');
    fixture.detectChanges();
    expect(fixture.debugElement.query(By.css('app-book-review-findings'))).toBeNull();
  });

  it('mounts the findings panel when the review row reports ready or stale', () => {
    component.onReviewStateChange('ready');
    fixture.detectChanges();
    expect(component.showFindings).toBeTrue();
    expect(fixture.debugElement.query(By.css('app-book-review-findings'))).not.toBeNull();

    component.onReviewStateChange('stale');
    fixture.detectChanges();
    expect(component.showFindings).toBeTrue();
    expect(fixture.debugElement.query(By.css('app-book-review-findings'))).not.toBeNull();
  });

  // The status row's own progress poll is torn down in its ngOnDestroy, so a build that finishes while
  // the row is off screen would leave the ledger on the PREVIOUS review. The registry polls the same job
  // regardless of who is mounted, so the dashboard watches the terminal there.
  describe('a1: the review build terminal is observed on the dashboard, not only on the row', () => {
    /** A tracked whole-book review build for this book. */
    function reviewJob(status: TrackedJob['status'], id = 'review-job-1'): TrackedJob {
      return {
        id, kind: 'review', bookId: 'book-1',
        scopeLabel: 'הספר כולו', titleHe: 'סקירת הספר', titleEn: 'Reviewing book',
        status, percent: status === 'succeeded' ? 100 : 50,
        completedChunks: null, totalChunks: null, chunkClock: EMPTY_CHUNK_CLOCK,
        message: '', startedAt: '2026-08-18T00:00:00.000Z', updatedAt: '2026-08-18T00:00:00.000Z',
      };
    }

    // The spy answers `reviewJob$` for ANY (bookId, kind), so the other assertions are blind to WHICH job
    // the dashboard asked for: a regression watching the book SUMMARY build, or another book's review,
    // would pass them. The call arguments are the only place that distinction exists in this suite.
    it('watches THIS book\'s REVIEW build, and asks for nothing else', () => {
      expect(jobRegistrySpy.jobByKindForBook$.calls.allArgs())
        .withContext('a summary build finishing must not bump the review findings ledger')
        .toEqual([['book-1', 'review']]);
    });

    it('re-points the watch at the NEW book when the dashboard switches books', () => {
      // The paired positive for the argument check: the watch is re-established per book, so a stale
      // subscription on the previous book cannot bump the new book's ledger.
      jobRegistrySpy.jobByKindForBook$.calls.reset();

      component.bookId = 'book-2';
      component.ngOnChanges({ bookId: new SimpleChange('book-1', 'book-2', false) });

      expect(jobRegistrySpy.jobByKindForBook$.calls.allArgs()).toEqual([['book-2', 'review']]);
    });

    it('bumps the findings token when a build finishes WITH THE STATUS ROW UNMOUNTED', () => {
      // The ledger is already on screen over the previous review, so `onReviewStateChange` sees no
      // transition and would bump nothing: the token is the only thing that makes it re-read.
      component.onReviewStateChange('ready');
      // The row is not there - exactly the state its own ngOnDestroy leaves behind.
      (component as any).reviewRow = undefined;
      const before = component.findingsRefreshToken;

      reviewJob$.next(reviewJob('running'));
      reviewJob$.next(reviewJob('succeeded'));

      expect(component.findingsRefreshToken).toBe(before + 1);
    });

    // The dedupe is keyed on the JOB ID, and the next two cases are the pair that says so: the negative
    // alone is satisfied by "a mounted row suppresses the bump", which would swallow the refresh for every
    // build after the first one the row handled.
    //
    // The stand-in is typed against the REAL row's shape, not a free literal: `handledTerminalJobId` is a
    // getter over the row's private loop guard. Its own contract is pinned in
    // `book-review-status-row.component.spec.ts` ("a1: handledTerminalJobId is the dashboard's dedupe key").
    function rowHandling(jobId: string | null): Pick<BookReviewStatusRowComponent, 'handledTerminalJobId'> & {
      loadBookReviewStatus: () => void;
    } {
      return { handledTerminalJobId: jobId, loadBookReviewStatus: () => { /* the row's own re-read */ } };
    }

    it('does NOT bump for a terminal the MOUNTED row has already handled (no duplicate re-read)', () => {
      component.onReviewStateChange('ready');
      // The row is present and its own poll drove this very job to terminal a moment ago.
      (component as any).reviewRow = rowHandling('review-job-1');
      const before = component.findingsRefreshToken;

      reviewJob$.next(reviewJob('running'));
      reviewJob$.next(reviewJob('succeeded'));

      expect(component.findingsRefreshToken).toBe(before);
    });

    it('DOES bump for the NEXT build, even though the row handled the previous one', () => {
      // The pair to the case above: the dedupe key is the id, so a row that handled build 1 must not
      // suppress build 2. "This row has handled A build" would leave the ledger stale from then on.
      component.onReviewStateChange('ready');
      (component as any).reviewRow = rowHandling('review-job-1');
      const before = component.findingsRefreshToken;

      reviewJob$.next(reviewJob('running', 'review-job-2'));
      reviewJob$.next(reviewJob('succeeded', 'review-job-2'));

      expect(component.findingsRefreshToken).toBe(before + 1);
    });

    it('does NOT bump for a build that was already terminal when this dashboard mounted', () => {
      component.onReviewStateChange('ready');
      (component as any).reviewRow = undefined;
      const before = component.findingsRefreshToken;

      // Never seen running here, so it is the state the page loaded with, not an event.
      reviewJob$.next(reviewJob('succeeded'));

      expect(component.findingsRefreshToken).toBe(before);
    });

    it('DOES bump once that same job is seen RUNNING and then finishes (it is the TRANSITION)', () => {
      // The pair to the case above. Without it, "never bumps for a succeeded job" passes too - and that
      // is the whole feature switched off. The discriminator is the running emission in between.
      component.onReviewStateChange('ready');
      (component as any).reviewRow = undefined;
      const before = component.findingsRefreshToken;

      reviewJob$.next(reviewJob('succeeded'));
      expect(component.findingsRefreshToken)
        .withContext('precondition: the page loaded on a finished build, which is not an event')
        .toBe(before);

      reviewJob$.next(reviewJob('running'));
      reviewJob$.next(reviewJob('succeeded'));

      expect(component.findingsRefreshToken).toBe(before + 1);
    });
  });

  it('bumps the findings refresh token on the transition INTO a findings-bearing state', () => {
    const before = component.findingsRefreshToken;
    component.onReviewStateChange('ready'); // unknown -> ready : a real transition
    expect(component.findingsRefreshToken).toBe(before + 1);

    // Staying within ready/stale does not bump again (avoids redundant re-reads).
    component.onReviewStateChange('stale');
    expect(component.findingsRefreshToken).toBe(before + 1);
  });

  // The row emits 'building' at the START of a rebuild, so the panel unmounts during the build and the
  // return to ready/stale is a fresh transition INTO a showing state: the token bumps and the panel
  // re-reads. Without the 'building' emit a ready->ready rebuild would not bump and the reader would keep
  // the PREVIOUS findings.
  it('rebuild cycle (ready -> building -> ready) bumps the findings token so the panel re-reads', () => {
    // Establish a showing state first (the review already built once).
    component.onReviewStateChange('ready');
    const afterFirstBuild = component.findingsRefreshToken;

    // User rebuilds: the row emits 'building' up front, then ready when the build finishes.
    component.onReviewStateChange('building');
    expect(component.showFindings).toBeFalse(); // panel unmounted during the build
    expect(component.findingsRefreshToken).toBe(afterFirstBuild); // no bump on the way out

    component.onReviewStateChange('ready');
    expect(component.showFindings).toBeTrue();
    // building -> ready is a fresh transition into a showing state: the token bumps so the panel re-reads.
    expect(component.findingsRefreshToken).toBe(afterFirstBuild + 1);
  });

  it('rebuild cycle ending in STALE (building -> stale) also bumps the token', () => {
    component.onReviewStateChange('stale');
    const afterFirstBuild = component.findingsRefreshToken;

    component.onReviewStateChange('building');
    component.onReviewStateChange('stale');
    expect(component.findingsRefreshToken).toBe(afterFirstBuild + 1);
  });

  it('onOpenChapterFromFinding emits openChapter with the anchor (wb3-f01 navigation seam)', () => {
    const anchor: ChapterAnchor = { chapterId: 'c-1', order: 1, title: 'Ch 1' };
    const emitted: ChapterAnchor[] = [];
    component.openChapter.subscribe((a) => emitted.push(a));

    component.onOpenChapterFromFinding(anchor);

    expect(emitted.length).toBe(1);
    expect(emitted[0].chapterId).toBe('c-1');
    expect(emitted[0].order).toBe(1);
    expect(emitted[0].title).toBe('Ch 1');
  });

  it('shows the Findings tab by default and toggles to the Story Bible tab (review ready)', () => {
    component.onReviewStateChange('ready');
    fixture.detectChanges();

    // Default: the Findings ledger is mounted, the Story Bible is not.
    expect(component.reviewTab).toBe('findings');
    expect(fixture.debugElement.query(By.css('app-book-review-findings'))).not.toBeNull();
    expect(fixture.debugElement.query(By.css('app-book-story-bible'))).toBeNull();

    // Click the Story Bible tab: the bible mounts, the ledger unmounts.
    fixture.debugElement.query(By.css('[data-testid="review-tab-bible"]')).nativeElement.click();
    fixture.detectChanges();

    expect(component.reviewTab).toBe('bible');
    expect(fixture.debugElement.query(By.css('app-book-story-bible'))).not.toBeNull();
    expect(fixture.debugElement.query(By.css('app-book-review-findings'))).toBeNull();
  });

  it('d1: openFinding selects the Findings tab and forwards to the ledger once it has mounted', (done) => {
    component.onReviewStateChange('ready');
    component.reviewTab = 'bible';
    fixture.detectChanges();
    expect(fixture.debugElement.query(By.css('app-book-review-findings'))).toBeNull();

    component.openFinding('f-9');
    // Held, not dropped: the ledger is @if-mounted behind the tab this call just selected.
    expect(component.reviewTab).toBe('findings');
    expect((component as any).pendingOpenFindingId).toBe('f-9');

    fixture.detectChanges();
    const ledger = component.findingsPanel;
    expect(ledger).toBeDefined();
    const openSpy = spyOn(ledger!, 'openFinding');
    // The drain runs from ngAfterViewChecked, which detectChanges above has already triggered once;
    // the request is published on a timer so the ledger's view state is not mutated inside that pass.
    setTimeout(() => {
      expect(openSpy).toHaveBeenCalledOnceWith('f-9');
      done();
    });
  });

  it('d1: a held finding is dropped if the reader moves to the Story Bible before the ledger mounts', () => {
    component.onReviewStateChange('ready');
    component.openFinding('f-9');
    component.reviewTab = 'bible';

    component.ngAfterViewChecked();

    expect((component as any).pendingOpenFindingId).toBeNull();
  });

  it('does NOT render the review tabs until the review is ready/stale', () => {
    expect(fixture.debugElement.query(By.css('[data-testid="review-tab-findings"]'))).toBeNull();
    expect(fixture.debugElement.query(By.css('app-book-story-bible'))).toBeNull();

    component.onReviewStateChange('not-built');
    fixture.detectChanges();
    expect(fixture.debugElement.query(By.css('[data-testid="review-tab-findings"]'))).toBeNull();
  });

  it('forwards bookId/bookLanguage/refreshToken + the openChapter seam to the Story Bible', () => {
    component.onReviewStateChange('ready');
    fixture.detectChanges();
    fixture.debugElement.query(By.css('[data-testid="review-tab-bible"]')).nativeElement.click();
    fixture.detectChanges();

    const bible = fixture.debugElement.query(By.css('app-book-story-bible')).componentInstance;
    expect(bible.bookId).toBe('book-1');
    expect(bible.bookLanguage).toBe('he');
    expect(bible.refreshToken).toBe(component.findingsRefreshToken);

    // The bible's openChapter routes through the same host stub as the findings panel (no throw).
    expect(() => bible.openChapter.emit({ chapterId: 'c-1', order: 1, title: 'Ch 1' })).not.toThrow();
  });

  it('localizes the review tab labels (he default, en when book language is English)', () => {
    expect(component.reviewTabLabel('findings')).toBe('ממצאים');
    expect(component.reviewTabLabel('bible')).toBe('ספר הסיפור');
    component.bookLanguage = 'en';
    expect(component.reviewTabLabel('findings')).toBe('Findings');
    expect(component.reviewTabLabel('bible')).toBe('Story Bible');
  });

  // The dashboard does not own the host "review running" affordance (no buildRunningChange @Output): the
  // editor derives it from the job registry, which the status rows publish to via track(). The
  // dashboard's own aggregate `buildRunning` getter reflects its internal review/summary state.
  describe('rf-c02: registry-derived build state (buildRunningChange @Output removed)', () => {
    it('no longer exposes a buildRunningChange @Output', () => {
      expect((component as any).buildRunningChange).toBeUndefined();
    });

    it('buildRunning getter still derives from the review row state (internal aggregate)', () => {
      component.onReviewStateChange('building');
      expect(component.buildRunning).toBeTrue();

      component.onReviewStateChange('ready');
      expect(component.buildRunning).toBeFalse();
    });

    it('buildRunning getter still derives from the SUMMARY row building flag (internal aggregate)', () => {
      component.onSummaryBuildingChange(true);
      expect(component.buildRunning).toBeTrue();

      component.onSummaryBuildingChange(false);
      expect(component.buildRunning).toBeFalse();
    });

    it('publishes the summary build to the job registry (track) when a build is driven through the hosted row', () => {
      // Re-stub the summary service so the real hosted summary row drives a Subject-backed build.
      const summarySvc = TestBed.inject(BookSummaryService) as any;
      const progressSvc = TestBed.inject(AnalysisProgressService) as any;
      summarySvc.buildBookSummary = () => of({ jobId: 'job-1', noOp: false } as any);
      summarySvc.getBookSummaryStatus = () => NEVER;
      progressSvc.pollBookSummaryProgress = () => NEVER;

      const summaryRow = fixture.debugElement
        .query(By.css('app-book-summary-status-row'))
        .componentInstance as { bookId: string; bookLanguage: string; onBuildBookSummary: () => void };
      summaryRow.bookId = 'book-1';
      summaryRow.bookLanguage = 'he';
      summaryRow.onBuildBookSummary();

      // The row published its build to the single registry so the editor affordance can read it.
      expect(jobRegistrySpy.track).toHaveBeenCalledWith('summary', 'book-1', 'job-1');
    });
  });

  // When a book-summary build COMPLETES (buildingChange true->false), the dashboard must re-fetch every
  // summary-derived surface: the chapter-summaries list + the Story Bible (both via [refreshSignal]) AND the
  // dashboard-owned profile card (via loadProfile()). Only a true->false transition fans out; a build START
  // (false->true) and no-change ticks must not.
  describe('summary-build-complete fan-out (c01 / rf-f04)', () => {
    it('bumps summaryDerivedRefresh and reloads the profile on a build COMPLETION (true -> false)', () => {
      const bookSvc = TestBed.inject(BookService);
      const getProfile = bookSvc.getProfile as jasmine.Spy;
      const profileCallsBefore = getProfile.calls.count();
      const refreshBefore = component.summaryDerivedRefresh;

      // A build starts (false -> true): no fan-out yet (nothing has completed).
      component.onSummaryBuildingChange(true);
      expect(component.summaryDerivedRefresh).toBe(refreshBefore);
      expect(getProfile.calls.count()).toBe(profileCallsBefore);

      // The build COMPLETES (true -> false): fan out to all summary-derived surfaces.
      component.onSummaryBuildingChange(false);
      expect(component.summaryDerivedRefresh).toBe(refreshBefore + 1);
      // The dashboard-owned profile card is re-fetched (its own [refreshSignal] does not exist).
      expect(getProfile.calls.count()).toBe(profileCallsBefore + 1);
    });

    it('does NOT fan out on a build START or a no-change tick', () => {
      const bookSvc = TestBed.inject(BookService);
      const getProfile = bookSvc.getProfile as jasmine.Spy;
      const profileCallsBefore = getProfile.calls.count();
      const refreshBefore = component.summaryDerivedRefresh;

      // false -> false (no build in flight, no completion).
      component.onSummaryBuildingChange(false);
      // false -> true (build starts).
      component.onSummaryBuildingChange(true);
      // true -> true (still building).
      component.onSummaryBuildingChange(true);

      expect(component.summaryDerivedRefresh).toBe(refreshBefore);
      expect(getProfile.calls.count()).toBe(profileCallsBefore);
    });

    it('binds summaryDerivedRefresh to the chapter-summaries surface', () => {
      // The chapter-brief list is the "inputs to this build" group inside stage 2's row group and a long
      // content list, so it defaults to collapsed. Open it before asserting the binding.
      expandSection('inputs');
      const cs = fixture.debugElement.query(By.css('app-book-chapter-summaries')).componentInstance;
      expect(cs.refreshSignal).toBe(component.summaryDerivedRefresh);

      // A completion bump propagates to the child's [refreshSignal].
      component.onSummaryBuildingChange(true);
      component.onSummaryBuildingChange(false);
      fixture.detectChanges();
      expect(cs.refreshSignal).toBe(component.summaryDerivedRefresh);
    });

    it('binds summaryDerivedRefresh to the Story Bible surface (when the review is ready/stale)', () => {
      // Mount the Story Bible: review ready + switch to the bible tab.
      component.onReviewStateChange('ready');
      fixture.detectChanges();
      fixture.debugElement.query(By.css('[data-testid="review-tab-bible"]')).nativeElement.click();
      fixture.detectChanges();

      const bible = fixture.debugElement.query(By.css('app-book-story-bible')).componentInstance;
      expect(bible.refreshSignal).toBe(component.summaryDerivedRefresh);

      // A completion bump propagates to the bible's [refreshSignal] (independent of its refreshToken).
      component.onSummaryBuildingChange(true);
      component.onSummaryBuildingChange(false);
      fixture.detectChanges();
      expect(bible.refreshSignal).toBe(component.summaryDerivedRefresh);
    });
  });

  it('renders the book profile sections once a profile loads (existing behavior intact)', () => {
    const bookSvc = TestBed.inject(BookService);
    (bookSvc.getProfile as jasmine.Spy).and.returnValue(
      of({ genre: 'Fantasy', synopsis: null, charactersJson: null, storyStructureJson: null } as any)
    );
    // Re-init to pick up the now-returning profile.
    component.bookId = 'book-2';
    fixture = TestBed.createComponent(BookDashboardComponent);
    component = fixture.componentInstance;
    component.bookId = 'book-2';
    component.bookLanguage = 'he';
    fixture.detectChanges();

    expect(fixture.debugElement.query(By.css('.overview-card'))).not.toBeNull();
  });

  // The host keeps THIS instance alive and just changes [bookId]; the dashboard-owned profile card and
  // active review tab must reset and the profile must reload, without double-loading on init.
  describe('reset on book switch (c02)', () => {
    function profileFor(genre: string): BookProfileDto {
      return {
        genre,
        synopsis: null,
        charactersJson: null,
        storyStructureJson: null,
      } as unknown as BookProfileDto;
    }

    it('loads the profile exactly once on first init (ngOnInit loads, ngOnChanges firstChange does not)', () => {
      const bookSvc = TestBed.inject(BookService);
      const getProfile = bookSvc.getProfile as jasmine.Spy;
      // The component was already created + detectChanges() in the outer beforeEach (one init load).
      expect(getProfile).toHaveBeenCalledTimes(1);
      expect(getProfile).toHaveBeenCalledWith('book-1');
    });

    it('reloads the profile and resets reviewTab and the parsed profile state when bookId changes in place', () => {
      const bookSvc = TestBed.inject(BookService);
      const getProfile = bookSvc.getProfile as jasmine.Spy;

      // Hold the next profile open so the reset is observable before the new profile arrives.
      const profile$ = new Subject<BookProfileDto>();
      getProfile.and.returnValue(profile$.asObservable());

      // Simulate the prior book's lingering dashboard-owned state (set by the user before the switch).
      component.reviewTab = 'bible';
      component.synopsisExpanded = true;
      component.expandedPlotNode = 'climax';
      component.profile = profileFor('OldGenre');

      const callsBefore = getProfile.calls.count();

      // The editor switches book in place: only [bookId] changes (non-firstChange).
      const previous = component.bookId;
      component.bookId = 'book-2';
      component.ngOnChanges({
      bookId: new SimpleChange(previous, 'book-2', false),
      });

      // Transient own-state cleared immediately on the switch (before the new profile resolves).
      expect(component.reviewTab).toBe('findings');
      expect(component.synopsisExpanded).toBeFalse();
      expect(component.expandedPlotNode).toBeNull();
      // Book A's profile card must not keep rendering under book B's title while the new GET is still
      // in flight: resetOwnState() nulls it synchronously (loadProfile() itself only assigns on `next`).
      expect(component.profile).withContext('OldGenre must not leak into the gap before NewGenre resolves').toBeNull();

      // Profile reloaded for the new book.
      expect(getProfile.calls.count()).toBe(callsBefore + 1);
      expect(getProfile).toHaveBeenCalledWith('book-2');

      // The new book's profile arrives on the held-open stream and replaces the stale one.
      profile$.next(profileFor('NewGenre'));
      expect(component.profile?.genre).toBe('NewGenre');
    });

    it('resets its internal review/summary state on book switch so book A\'s building does not leak into '
      + 'book B\'s dashboard aggregate during the gap before its status loads', () => {
      // Book A's developmental review is running: reviewState='building' and the dashboard aggregate is true.
      component.onReviewStateChange('building');
      expect(component.buildRunning).toBeTrue();

      // The editor switches book in place (non-firstChange). The new book's review status has NOT loaded
      // yet (getReviewStatus is the default NEVER), so the review row will not re-emit for a while.
      const previous = component.bookId;
      component.bookId = 'book-2';
      component.ngOnChanges({ bookId: new SimpleChange(previous, 'book-2', false) });

      // The cached review state is reset immediately, so the stale 'building' from book A cannot keep the
      // dashboard's own aggregate lit for book B across the async status-load gap. (The HOST "review
      // running" affordance's wrong-book guard lives in the editor, whose one activeJobs$ subscription
      // filters on the current bookId; covered in the editor spec.)
      expect(component.reviewState).toBe('unknown');
      expect(component.buildRunning).toBeFalse();
    });

    it('does NOT reload or reset on the first ngOnChanges (firstChange) so init loads only once', () => {
      const bookSvc = TestBed.inject(BookService);
      const getProfile = bookSvc.getProfile as jasmine.Spy;
      const callsBefore = getProfile.calls.count();

      component.reviewTab = 'bible';
      // The very first @Input binding fires ngOnChanges with firstChange=true; it must be a no-op
      // here (ngOnInit already owns the one init load).
      component.ngOnChanges({
      bookId: new SimpleChange(undefined, component.bookId, true),
      });

      expect(getProfile.calls.count()).toBe(callsBefore);
      expect(component.reviewTab).toBe('bible'); // untouched on firstChange
    });
  });

  // (e) Profile/Story-Bible must stay readable (not blocked by a full-panel spinner) while the
  //     review is building. The `loading && !profile` guard only shows the "טוען" text when there
  //     is NO profile at all; once a profile exists it is always shown regardless of loading state.
  // (f) When summary is READY but the review is NOT built, the review build is the leading next action.
  describe('rf-f04: staging/prominence', () => {
    it('(e) profile sections remain rendered during a review build (loading && !profile guard is false when profile exists)', () => {
      // Simulate a profile already loaded and a review build starting.
      // component.profile is private — stub it via the bookService returning a profile on init.
      const bookSvc = TestBed.inject(BookService);
      (bookSvc.getProfile as jasmine.Spy).and.returnValue(
        of({ genre: 'Fantasy', synopsis: 'A tale of two cities', charactersJson: null, storyStructureJson: null } as any)
      );

      // Re-create the component so ngOnInit loads the stubbed profile.
      fixture = TestBed.createComponent(BookDashboardComponent);
      component = fixture.componentInstance;
      component.bookId = 'book-loaded';
      component.bookLanguage = 'he';
      fixture.detectChanges();

      // Profile is now loaded: overview-card is rendered.
      expect(fixture.debugElement.query(By.css('.overview-card'))).not.toBeNull();

      // Now a review build starts (reviewState => 'building'). The review row emits 'building'.
      component.onReviewStateChange('building');
      // Also simulate the loading flag being true (e.g. re-fetch triggered elsewhere).
      // Even with loading=true, because profile is non-null the guard (loading && !profile) is false.
      (component as any).loading = true;
      fixture.detectChanges();

      // Profile sections remain visible: no blank panel, no full-page blocking spinner.
      expect(fixture.debugElement.query(By.css('.overview-card'))).not.toBeNull();
      // The "טוען" placeholder is NOT shown because profile is non-null.
      const loadingHint = fixture.debugElement.nativeElement.querySelector('.empty-hint');
      // .empty-hint may appear as "no profile" hint — it must NOT be the loading text when profile exists.
      // The loading guard is `@if (loading && !profile)` so with a profile present, no hint is shown.
      expect(loadingHint).toBeNull();
    });

    it('(e) no full-panel blank while review builds: buildRunning true but profile stays rendered', () => {
      // Stub a pre-loaded profile.
      const bookSvc = TestBed.inject(BookService);
      (bookSvc.getProfile as jasmine.Spy).and.returnValue(
        of({ genre: 'Thriller', synopsis: null, charactersJson: null, storyStructureJson: null } as any)
      );
      fixture = TestBed.createComponent(BookDashboardComponent);
      component = fixture.componentInstance;
      component.bookId = 'book-2';
      component.bookLanguage = 'he';
      fixture.detectChanges();

      // Profile loaded.
      expect(fixture.debugElement.query(By.css('.overview-card'))).not.toBeNull();

      // Review build starts.
      component.onReviewStateChange('building');
      expect(component.buildRunning).toBeTrue();
      fixture.detectChanges();

      // Profile must remain visible, showFindings is false (building state), but profile card is present.
      expect(component.showFindings).toBeFalse();
      expect(fixture.debugElement.query(By.css('.overview-card'))).not.toBeNull();
    });

    it('(f) the review build is the spine\'s offered action when briefs are ready and the review is not built', () => {
      // The spine derives stage 3 from the review payload. Briefs present, review never built -> stage 3 is `not-started` and offers the build.
      component.chapters = [
        { id: 'ch-1', title: 'One', partName: null, order: 0, wordCount: 120, updatedAt: '2026-01-01T00:00:00Z' },
      ];
      component.onReviewStatusChange({
        bookId: 'book-1', language: 'he', hasReview: false, findingCount: 0, openFindingCount: 0,
        resolvedFindingCount: 0, lastUpdatedAt: null, builtWithDifferentModel: false, staleVsBriefs: false,
        hasBriefs: true, activeBuildJobId: null, ready: false, chaptersReviewed: 0, chaptersTotal: 1,
        windowCount: 0, ranSynthesis: false, ranContinuityReduce: false, failedWindows: 0,
      });
      component.onReviewStateChange('not-built');
      fixture.detectChanges();

      expect(
        fixture.debugElement.query(By.css('[data-testid="spine-stage-review"]'))?.nativeElement.dataset.state,
      ).toBe('not-started');
      expect(fixture.debugElement.query(By.css('[data-testid="spine-action-review"]'))).not.toBeNull();
    });

    it('(f) review is the prominent next action: showFindings is false and the review row Build CTA is the leading action', () => {
      // When review state is not-built, the findings panel is hidden (owned by the review status row),
      // so the primary visible action is the Build assessment CTA in the status row.
      component.onReviewStateChange('not-built');
      fixture.detectChanges();

      // No findings panel: the review CTA in the status row is the only review-related action.
      expect(component.showFindings).toBeFalse();
      expect(fixture.debugElement.query(By.css('app-book-review-findings'))).toBeNull();
      // The review status row is always present (it owns the Build CTA while not built).
      expect(fixture.debugElement.query(By.css('app-book-review-status-row'))).not.toBeNull();
    });
  });

  // The spine NAMES an intent; the dashboard maps it. Going to the BUILD (the status rows) and going to
  // the FINDINGS (the ledger) are different destinations, and the second also has to select the Findings
  // tab.

  describe('w2: spine action dispatch', () => {
    it('open-findings selects the Findings tab, emits switchToReview and scrolls to the findings anchor', () => {
      component.reviewTab = 'bible';
      let emitCount = 0;
      component.switchToReview.subscribe(() => emitCount++);
      const findingsScrollSpy = jasmine.createSpy('findingsScroll');
      const statusRowsScrollSpy = jasmine.createSpy('statusRowsScroll');
      (component as any).findingsAnchor = { nativeElement: { scrollIntoView: findingsScrollSpy } };
      (component as any).statusRowsAnchor = { nativeElement: { scrollIntoView: statusRowsScrollSpy } };

      component.onSpineAction({ stage: 'review', action: 'open-findings' });

      expect(component.reviewTab).toBe('findings');
      expect(emitCount).toBe(1);
      expect(findingsScrollSpy).toHaveBeenCalledOnceWith({ behavior: 'smooth', block: 'start' });
      expect(statusRowsScrollSpy).not.toHaveBeenCalled();
    });

    it('build-briefs and build-review scroll to the STATUS ROWS and leave the review tab alone', () => {
      const findingsScrollSpy = jasmine.createSpy('findingsScroll');
      const statusRowsScrollSpy = jasmine.createSpy('statusRowsScroll');
      (component as any).findingsAnchor = { nativeElement: { scrollIntoView: findingsScrollSpy } };
      (component as any).statusRowsAnchor = { nativeElement: { scrollIntoView: statusRowsScrollSpy } };
      component.reviewTab = 'bible';

      component.onSpineAction({ stage: 'briefs', action: 'build-briefs' });
      component.onSpineAction({ stage: 'review', action: 'build-review' });

      expect(statusRowsScrollSpy).toHaveBeenCalledTimes(2);
      expect(findingsScrollSpy).not.toHaveBeenCalled();
      expect(component.reviewTab).toBe('bible');
    });

    it('a blocked review stage offers build-briefs, and it lands on the briefs row (the fix, not a dead end)', () => {
      const statusRowsScrollSpy = jasmine.createSpy('statusRowsScroll');
      (component as any).statusRowsAnchor = { nativeElement: { scrollIntoView: statusRowsScrollSpy } };
      component.chapters = [
        { id: 'ch-1', title: 'One', partName: null, order: 0, wordCount: 90, updatedAt: '2026-01-01T00:00:00Z' },
      ];
      component.onReviewStatusChange({
        bookId: 'book-1', language: 'he', hasReview: false, findingCount: 0, openFindingCount: 0,
        resolvedFindingCount: 0, lastUpdatedAt: null, builtWithDifferentModel: false, staleVsBriefs: false,
        hasBriefs: false, activeBuildJobId: null, ready: false, chaptersReviewed: 0, chaptersTotal: 1,
        windowCount: 0, ranSynthesis: false, ranContinuityReduce: false, failedWindows: 0,
      });
      fixture.detectChanges();

      const row = fixture.debugElement.query(By.css('[data-testid="spine-stage-review"]'));
      expect(row.nativeElement.dataset.state).toBe('blocked');
      const action = fixture.debugElement.query(By.css('[data-testid="spine-action-review"]'));
      action.nativeElement.click();

      expect(statusRowsScrollSpy).toHaveBeenCalledOnceWith({ behavior: 'smooth', block: 'start' });
    });

    it('open-import bubbles up rather than routing here (the host owns the Router)', () => {
      let imports = 0;
      component.openImport.subscribe(() => imports++);

      component.onSpineAction({ stage: 'import', action: 'open-import' });

      expect(imports).toBe(1);
    });

    it('a chapter picked out of stage 4 is emitted through the EXISTING openChapter seam', () => {
      const seen: ChapterAnchor[] = [];
      component.openChapter.subscribe(a => seen.push(a));

      component.onSpineOpenChapter({ chapterId: 'ch-7', title: 'Seven', order: 6, running: false });

      expect(seen).toEqual([{ chapterId: 'ch-7', order: 6, title: 'Seven' }]);
    });

    it('spine actions are safe no-ops when the anchors are not yet available', () => {
      (component as any).findingsAnchor = undefined;
      (component as any).statusRowsAnchor = undefined;
      expect(() => component.onSpineAction({ stage: 'review', action: 'open-findings' })).not.toThrow();
      expect(() => component.onSpineAction({ stage: 'briefs', action: 'build-briefs' })).not.toThrow();
      expect(() => component.onSpineAction({ stage: 'export', action: 'open-export' })).not.toThrow();
    });

    it('the spine Export action leaves the page through the openExport output (the host owns routing)', () => {
      let exports = 0;
      component.openExport.subscribe(() => exports++);

      component.onSpineAction({ stage: 'export', action: 'open-export' });

      expect(exports).toBe(1);
    });

    it('the header Export button raises the SAME output, so both entry points land in one place', () => {
      let exports = 0;
      component.openExport.subscribe(() => exports++);

      const btn = fixture.debugElement.query(By.css('[data-testid="dashboard-export-btn"]'));
      expect(btn).withContext('the dashboard carries its own way to export').not.toBeNull();
      (btn.nativeElement as HTMLElement).click();

      expect(exports).toBe(1);
    });

    it('mounts the whole-book proofread row inside the status card, bound to the book context', () => {
      const row = fixture.debugElement.query(By.directive(BookProofreadStatusRowComponent));
      expect(row).withContext('the row is mounted').not.toBeNull();
      const card = fixture.nativeElement.querySelector('.book-status-card') as HTMLElement;
      expect(card.contains(row.nativeElement)).withContext('inside .book-status-card').toBeTrue();
      const inst = row.componentInstance as BookProofreadStatusRowComponent;
      expect(inst.bookId).toBe(component.bookId);
      expect(inst.bookLanguage).toBe(component.bookLanguage);
      expect(inst.chapterCount).toBe(component.chapterCount);
      expect(inst.chaptersWithText).toBe(component.chaptersWithText);
      // Between the review row and the writing-style row, not inside the review's collapsible.
      const reviewRow = fixture.nativeElement.querySelector('app-book-review-status-row') as HTMLElement;
      const baselineRow = fixture.nativeElement.querySelector('app-book-style-baseline-status-row') as HTMLElement;
      expect(reviewRow.compareDocumentPosition(row.nativeElement) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(row.nativeElement.compareDocumentPosition(baselineRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("the row's annotated download leaves through openExport WITH the kind", () => {
      const seen: unknown[] = [];
      component.openExport.subscribe(k => seen.push(k));
      const row = fixture.debugElement.query(By.directive(BookProofreadStatusRowComponent));
      (row.componentInstance as BookProofreadStatusRowComponent).openExport.emit('book-docx-proofread');
      expect(seen).toEqual(['book-docx-proofread']);
    });

    it("stage 4's action scrolls to the proofread row and switches to review mode", () => {
      const anchor = (component as any).proofreadAnchor.nativeElement as HTMLElement;
      const scroll = spyOn(anchor, 'scrollIntoView');
      let switched = 0;
      component.switchToReview.subscribe(() => switched++);
      component.onSpineAction({ stage: 'chapter-passes', action: 'open-book-proofread' });
      expect(scroll).toHaveBeenCalled();
      expect(switched).toBe(1);
    });

    it('the stage 4 action is a safe no-op before its anchor exists', () => {
      (component as any).proofreadAnchor = undefined;
      expect(() => component.onSpineAction({ stage: 'chapter-passes', action: 'open-book-proofread' })).not.toThrow();
    });
  });

  // On a book with no chapters the page must not report a stage as done or offer `Build review` while
  // the panel below says the briefs are not built. Pinned here as well as in the spine's own suite: it
  // has to hold through the real host wiring, not only in isolation.

  describe('w2: an empty book contradicts nothing', () => {
    it('shows Import as the lit stage and the review as blocked, with nothing reading done', () => {
      component.chapters = [];
      component.onReviewStatusChange(null);
      component.onSummaryStatusChange(null);
      (component as any).rebuildSpineSignals();
      fixture.detectChanges();

      const stateOf = (id: string) =>
        fixture.debugElement.query(By.css(`[data-testid="spine-stage-${id}"]`)).nativeElement.dataset.state;

      expect(stateOf('import')).toBe('not-started');
      expect(stateOf('briefs')).toBe('blocked');
      expect(stateOf('review')).toBe('blocked');
      expect(stateOf('chapter-passes')).toBe('blocked');
      // Stage 5 states this BOOK's truth (nothing to export yet).
      expect(stateOf('export')).toBe('blocked');
      // The Import row is the one that opens, and it is the one that offers the action.
      expect(fixture.debugElement.query(By.css('[data-testid="spine-stage-body-import"]'))).not.toBeNull();
      expect(fixture.debugElement.query(By.css('[data-testid="spine-action-import"]'))).not.toBeNull();
      // NOTHING claims readiness anywhere in the spine.
      const spine = fixture.debugElement.query(By.css('[data-testid="stage-spine"]')).nativeElement as HTMLElement;
      expect(spine.querySelectorAll('[data-state="ready"]').length).toBe(0);
    });

    it('offers the SAME walkable action on every blocked row (no CTA contradicts another)', () => {
      component.chapters = [];
      component.onReviewStatusChange(null);
      component.onSummaryStatusChange(null);
      (component as any).rebuildSpineSignals();
      fixture.detectChanges();

      // Every blocked stage points at the one door that opens (a build-briefs CTA would land the user on
      // a briefs row that also cannot build).
      let imports = 0;
      component.openImport.subscribe(() => imports++);
      for (const stage of ['briefs', 'review', 'chapter-passes', 'export']) {
        fixture.debugElement
          .query(By.css(`[data-testid="spine-stage-head-${stage}"]`))
          .nativeElement.click();
        fixture.detectChanges();
        fixture.debugElement
          .query(By.css(`[data-testid="spine-action-${stage}"]`))
          .nativeElement.click();
      }
      expect(imports).toBe(4);
    });

    it('hands the build rows the SAME chapter count the spine derives from, so they cannot disagree', () => {
      component.chapters = [];
      (component as any).rebuildSpineSignals();
      fixture.detectChanges();

      const rows = [
        fixture.debugElement.query(By.css('app-book-summary-status-row')),
        fixture.debugElement.query(By.css('app-book-review-status-row')),
        fixture.debugElement.query(By.css('app-book-style-baseline-status-row')),
      ];
      for (const row of rows) {
        expect(row).not.toBeNull();
        expect(row.componentInstance.chapterCount).toBe(0);
        expect(row.componentInstance.blockedByImport)
          .withContext(`${row.name} must refuse its build on a book with no chapters`)
          .toBeTrue();
      }
      expect(component.spineSignals.chapterCount).toBe(0);
    });

    it('leaves the build rows alone while the chapter list has NOT arrived (null is not empty)', () => {
      component.chapters = null;
      (component as any).rebuildSpineSignals();
      fixture.detectChanges();

      const row = fixture.debugElement.query(By.css('app-book-summary-status-row'));
      expect(row.componentInstance.chapterCount).toBeNull();
      expect(row.componentInstance.chaptersWithText).toBeNull();
      expect(row.componentInstance.blockedByImport).toBeFalse();
    });

    /**
     * `chapterCount` alone answers only the empty book. On a book whose chapters were all created empty
     * the spine says "nothing has been written in them" and stage 5 is `blocked`, so the three rows must
     * be blocked too instead of offering a real model run. The host feeds BOTH counts from one getter
     * each, and the rows and the spine read them through the same predicate.
     */
    it('hands the build rows the TEXT count too, so rows-with-no-text cannot escape the precondition', () => {
      component.chapters = [
        { id: 'ch-1', title: 'One', partName: null, order: 0, wordCount: 0, updatedAt: '2026-01-01T00:00:00Z' },
        { id: 'ch-2', title: 'Two', partName: null, order: 1, wordCount: 0, updatedAt: '2026-01-01T00:00:00Z' },
        { id: 'ch-3', title: 'Three', partName: null, order: 2, wordCount: 0, updatedAt: '2026-01-01T00:00:00Z' },
      ];
      // Stage 5's own signal, which the host binds from the book payload: nothing here can be exported
      // either, which is what the server would say about three chapters with nothing in them.
      component.exportableChapterCount = 0;
      (component as any).rebuildSpineSignals();
      fixture.detectChanges();

      const rows = [
        fixture.debugElement.query(By.css('app-book-summary-status-row')),
        fixture.debugElement.query(By.css('app-book-review-status-row')),
        fixture.debugElement.query(By.css('app-book-style-baseline-status-row')),
      ];
      for (const row of rows) {
        expect(row).not.toBeNull();
        expect(row.componentInstance.chapterCount).toBe(3);
        expect(row.componentInstance.chaptersWithText).toBe(0);
        expect(row.componentInstance.blockedByImport)
          .withContext(`${row.name} must refuse a build the server would answer as a no-op`)
          .toBeTrue();
      }
      // And the spine beside them is derived from the SAME two numbers, so the screen cannot contradict
      // itself. Stage 5 reads a THIRD number (the exporter's own count, an @Input from the host); this
      // book has none of the three.
      expect(component.spineSignals.chapterCount).toBe(3);
      expect(component.spineSignals.chaptersWithText).toBe(0);
      expect(component.spineSignals.chaptersExportable).toBe(0);
      expect(fixture.debugElement.query(By.css('[data-testid="spine-stage-export"]')).attributes['data-state'])
        .toBe('blocked');
      expect(fixture.debugElement.query(By.css('[data-testid="spine-stage-briefs"]')).attributes['data-state'])
        .toBe('blocked');
    });

    /**
     * `exportableChapterCount` is a SEPARATE input that can move on its own: a chapter's stored document
     * becomes renderable without the chapter list changing (the first save into a freshly imported
     * book). A host that re-asks the server for the count alone must still rebuild the spine, or stage 5
     * renders the previous answer.
     *
     * The rebind goes through `ngOnChanges` explicitly because setting an `@Input` FIELD fires none.
     */
    it('rebuilds the spine when only exportableChapterCount is rebound (D14)', () => {
      const chapters = [
        { id: 'ch-1', title: 'One', partName: null, order: 0, wordCount: 900, updatedAt: '2026-01-01T00:00:00Z' },
      ];
      component.chapters = chapters;
      component.exportableChapterCount = 0;
      (component as any).rebuildSpineSignals();
      fixture.detectChanges();
      expect(fixture.debugElement.query(By.css('[data-testid="spine-stage-export"]')).attributes['data-state'])
        .withContext('imported and never opened: rows exist, the exporter can make nothing from them')
        .toBe('blocked');

      // The host re-asked the SERVER and only the count came back different. The chapter list is the same
      // array, so `changes['chapters']` cannot be what saves this.
      component.exportableChapterCount = 1;
      component.ngOnChanges({ exportableChapterCount: new SimpleChange(0, 1, false) });
      fixture.detectChanges();

      expect(component.chapters).withContext('the list must be untouched, or this proves nothing').toBe(chapters);
      expect(component.spineSignals.chaptersExportable).toBe(1);
      expect(fixture.debugElement.query(By.css('[data-testid="spine-stage-export"]')).attributes['data-state'])
        .withContext('stage 5 must follow the count it is given, not the one it happened to mount with')
        .toBe('ready');
    });

    it('re-enables every build row as soon as one chapter carries text', () => {
      component.chapters = [
        { id: 'ch-1', title: 'One', partName: null, order: 0, wordCount: 42, updatedAt: '2026-01-01T00:00:00Z' },
        { id: 'ch-2', title: 'Two', partName: null, order: 1, wordCount: 0, updatedAt: '2026-01-01T00:00:00Z' },
      ];
      (component as any).rebuildSpineSignals();
      fixture.detectChanges();

      for (const sel of ['app-book-summary-status-row', 'app-book-review-status-row', 'app-book-style-baseline-status-row']) {
        const row = fixture.debugElement.query(By.css(sel));
        expect(row.componentInstance.chaptersWithText).toBe(1);
        expect(row.componentInstance.blockedByImport).withContext(sel).toBeFalse();
      }
    });
  });

  describe('w5 / Q4-A: the bare circular arrow is folded into the formal build row', () => {
    it('renders NO icon-only refresh control anywhere in the header', () => {
      expect(fixture.debugElement.query(By.css('.refresh-btn'))).toBeNull();
      const header = fixture.debugElement.query(By.css('.dashboard-header')).nativeElement as HTMLElement;
      expect(header.textContent).not.toContain('⟳');
    });

    it('keeps the Export button in the header action cluster (it must not vanish with the arrow)', () => {
      const cluster = fixture.debugElement.query(By.css('.dashboard-header .header-actions'));
      expect(cluster).not.toBeNull();
      const btn = cluster.query(By.css('[data-testid="dashboard-export-btn"]'));
      expect(btn).not.toBeNull();

      let exports = 0;
      component.openExport.subscribe(() => exports++);
      (btn.nativeElement as HTMLElement).click();
      expect(exports).withContext('the Export button still raises openExport').toBe(1);
    });

    it('the empty profile state points at the build row instead of at a removed icon', () => {
      // The default BookService stub returns NEVER for getProfile, so `profile` is null: this IS the
      // empty state a book with no profile hits.
      component.loading = false;
      fixture.detectChanges();
      const hint = fixture.debugElement.query(By.css('.empty-hint')).nativeElement as HTMLElement;
      expect(hint.textContent).not.toContain('⟳');
      expect(hint.textContent).toContain('תקצירי ספר');
    });
  });

  describe('w5 / Q6-A + MOVE-1: the writing-style build lives beside the other whole-book builds', () => {
    it('mounts the writing-style row inside the SAME status card as the briefs and review rows', () => {
      const card = fixture.debugElement.query(By.css('.book-status-card'));
      expect(card.query(By.css('app-book-summary-status-row'))).not.toBeNull();
      expect(card.query(By.css('app-book-review-status-row'))).not.toBeNull();
      expect(card.query(By.css('app-book-style-baseline-status-row')))
        .withContext('the relocated build must sit beside its peers, not in an area of its own')
        .not.toBeNull();
    });

    it('forwards the book context to the writing-style row', () => {
      const row = fixture.debugElement.query(By.css('app-book-style-baseline-status-row')).componentInstance;
      expect(row.bookId).toBe('book-1');
      expect(row.bookLanguage).toBe('he');
    });

    it('passes the retarget focus token through to the row that owns the scroll', () => {
      component.focusBaselineToken = 3;
      fixture.detectChanges();
      const row = fixture.debugElement.query(By.css('app-book-style-baseline-status-row')).componentInstance;
      expect(row.focusToken).toBe(3);
    });
  });

  describe('w5 / Q8-C: the chapter-brief card reads as the inputs to stage 2s build', () => {
    it('sits INSIDE the briefs row group, after the briefs row, not as a card of its own', () => {
      const group = fixture.debugElement.query(By.css('.book-status-card [data-testid="inputs-to-this-build"]'));
      expect(group).withContext('the inputs group belongs to stage 2s row group').not.toBeNull();
      expect(fixture.debugElement.query(By.css('.book-dashboard > .chapter-summaries-card')))
        .withContext('the standalone chapter-summaries card is gone')
        .toBeNull();
    });

    it('carries the explanation OUTSIDE the fold, so the relationship survives a collapse', () => {
      const explainer = fixture.debugElement.query(By.css('[data-testid="inputs-to-this-build"] .inputs-explainer'));
      expect(explainer).not.toBeNull();
      // The copy carries the whole explanation, so it must name both the build it feeds and the effect of
      // editing one by hand.
      expect(explainer.nativeElement.textContent).toContain('תקצירי הספר');
      expect(explainer.nativeElement.textContent).toContain('עריכה ידנית');
      // It is outside the collapsible, so folding the list does not fold the explanation away.
      expect(explainer.nativeElement.closest('.cs-body')).toBeNull();
    });

    it('names the group "the inputs to this build" in both languages', () => {
      const headingText = () =>
        (fixture.debugElement.query(By.css('[data-testid="collapse-toggle-inputs"]')).nativeElement as HTMLElement)
          .textContent ?? '';
      expect(headingText()).toContain('הקלט לבנייה הזו');

      component.bookLanguage = 'en';
      fixture.detectChanges();
      expect(headingText()).toContain('The inputs to this build');
    });
  });

  describe('w5 / the collapse directive: what folds, what must never fold', () => {
    /** Every collapsible section the dashboard renders, by its section id. */
    function sectionIds(): string[] {
      return fixture.debugElement
        .queryAll(By.css('app-collapsible-section .cs'))
        .map((d) => (d.nativeElement as HTMLElement).getAttribute('data-section') ?? '');
    }

    it('collapses at two levels: a major part (the review findings group) and inner elements', () => {
      component.reviewState = 'ready';
      fixture.detectChanges();
      const ids = sectionIds();
      expect(ids).toContain('review-findings');   // a major part
      expect(ids).toContain('inputs');            // an element inside stage 2s row group
      expect(ids).toContain('character-register');
    });

    it('DEFAULTS to the current layout: expanded everywhere except the two long content lists', () => {
      component.reviewState = 'ready';
      fixture.detectChanges();
      // Expanded by default: nothing the reader sees today is hidden by this change.
      expect(fixture.debugElement.query(By.css('[data-testid="collapse-body-review-findings"]'))).not.toBeNull();
      // Collapsed by default: the two long lists.
      expect(fixture.debugElement.query(By.css('[data-testid="collapse-body-inputs"]'))).toBeNull();
      expect(fixture.debugElement.query(By.css('[data-testid="collapse-body-character-register"]'))).toBeNull();
    });

    /**
     * THE NEVER-COLLAPSE CLASS, asserted against the rendered DOM: an element whose visibility IS a
     * warning must never sit in a fold. It fails in BOTH directions a regression can take:
     *
     *  - wrapped in an EXPANDED collapsible -> the element has a `[data-testid^="collapse-body-"]`
     *    ancestor, and the ancestor assertion goes red;
     *  - wrapped in a COLLAPSED one -> Ivy leaves the projected nodes unattached, so the element is not in
     *    the DOM at all and the presence assertion goes red first.
     *
     * The `.closest()` target is the collapse BODY rather than `app-collapsible-section`, because the body
     * is the thing that actually disappears.
     */
    it('the never-collapse class: nothing whose visibility IS the warning may sit inside a fold', () => {
      component.reviewState = 'ready';
      fixture.detectChanges();

      const neverCollapse: Array<[string, string]> = [
        ['app-stage-spine', 'the spine is the wave centerpiece; it must not be foldable out of sight'],
        ['app-book-summary-status-row', 'a blocked / stale / building / consent state must not be foldable'],
        ['app-book-review-status-row', 'a blocked / stale / building / consent state must not be foldable'],
        ['app-book-style-baseline-status-row', 'a blocked / stale / building / consent state must not be foldable'],
        // It renders `fallbackWarning` off a server flag that arrives with NO user action, plus
        // `saveError` and the consent prompt. Scoped to the foot-of-page card because the OTHER mounted
        // toggle lives inside the review status row, and a bare `app-tier-toggle` would let that one
        // satisfy the presence assertion for a settings row that had been folded out of the DOM.
        ['.book-tier-default-card app-tier-toggle', 'the book-default tier row carries the server-driven fallback warning'],
      ];

      for (const [selector, why] of neverCollapse) {
        const found = fixture.debugElement.queryAll(By.css(selector));
        expect(found.length).withContext(`${selector} is not rendered at all: ${why}`).toBeGreaterThan(0);
        for (const one of found) {
          expect((one.nativeElement as HTMLElement).closest('[data-testid^="collapse-body-"]'))
            .withContext(`${selector} must not sit inside a collapsible body: ${why}`)
            .toBeNull();
        }
      }
    });

    it('records a verdict for EVERY section it renders, so the set stays complete', () => {
      component.reviewState = 'ready';
      fixture.detectChanges();
      // The collapsible set, DISCOVERED from the DOM rather than restated, against the sections whose
      // collapse verdict is argued in the component template. A NEW `app-collapsible-section` goes red here
      // until its verdict is written down beside the others. The four profile cards carry their own
      // verdict (the comment above them in the template) and are absent here only because this fixture's
      // `getProfile` never answers.
      expect(sectionIds().sort()).toEqual(
        ['character-register', 'inputs', 'review-findings'].sort(),
      );
    });

    it('persists a fold per book, under a book-scoped key', () => {
      expandSection('inputs');
      expect(fixture.debugElement.query(By.css('[data-testid="collapse-body-inputs"]'))).not.toBeNull();

      const raw = localStorage.getItem('pd:dashboard-collapse:book-1');
      expect(raw).not.toBeNull();
      expect(JSON.parse(raw as string)['inputs']).toBeFalse();
    });

    it('restores the remembered fold on the next mount of the same book', () => {
      // `review-findings` defaults EXPANDED, so a stored `true` proves storage outranks the default
      // rather than merely agreeing with it.
      localStorage.setItem('pd:dashboard-collapse:book-1', JSON.stringify({ 'review-findings': true }));

      const second = TestBed.createComponent(BookDashboardComponent);
      second.componentInstance.bookId = 'book-1';
      second.componentInstance.bookLanguage = 'he';
      second.componentInstance.reviewState = 'ready';
      second.detectChanges();

      expect(second.debugElement.query(By.css('[data-testid="collapse-toggle-review-findings"]')))
        .withContext('the section must be mounted for this to mean anything')
        .not.toBeNull();
      expect(second.debugElement.query(By.css('[data-testid="collapse-body-review-findings"]')))
        .withContext('a section the reader folded stays folded for that book')
        .toBeNull();
      second.destroy();
    });
  });
});

/**
 * A tier change on the dashboard re-reads BOTH model-dependent statuses.
 *
 * The dashboard mounts TWO tier toggles against one book - the book-default row at the foot and the one
 * inside the review status row - and both the summary status and the review status carry a
 * `builtWithDifferentModel` flag computed against the ACTIVE MODEL. So whichever toggle is used, both rows'
 * cross-model staleness verdicts are stale the instant the write lands.
 *
 * The two things this suite is really for:
 *  - BOTH dispatch branches inherit the SAME guarded loaders. A branch that refreshed only one row, or that
 *    issued a fetch of its own beside the row's, is the shape to avoid.
 *  - the re-read SUPERSEDES an in-flight status read rather than racing it, asserted on the older request
 *    being cancelled - which needs the request held OPEN across assertions, not an `of()` that has already
 *    closed the window by the time the assertion runs.
 */
describe('BookDashboardComponent tier-change refresh (tier-ux-rework fixes c04)', () => {
  interface OpenRequest<T> {
    /** Held OPEN across assertions: the caller decides when (and whether) this request ever answers. */
    subject: Subject<T>;
    /** True once the caller detached from this request, i.e. it was superseded/cancelled. */
    cancelled: boolean;
  }

  let component: BookDashboardComponent;
  let fixture: ComponentFixture<BookDashboardComponent>;
  let summaryReads: OpenRequest<unknown>[];
  let reviewReads: OpenRequest<BookReviewStatusDto>[];

  /** A status GET that answers only on demand and records when the caller detaches from it. */
  function trackedRead<T>(log: OpenRequest<T>[]): Observable<T> {
    const entry: OpenRequest<T> = { subject: new Subject<T>(), cancelled: false };
    log.push(entry);
    return new Observable<T>((sub) => {
      const inner = entry.subject.subscribe(sub);
      return () => {
        entry.cancelled = true;
        inner.unsubscribe();
      };
    });
  }

  /** A NOT-BUILT review status: enough for the row (and therefore its tier toggle) to render at all. */
  function notBuiltReview(): BookReviewStatusDto {
    return {
      bookId: 'book-1',
      language: 'he',
      hasReview: false,
      findingCount: 0,
      openFindingCount: 0,
      resolvedFindingCount: 0,
      lastUpdatedAt: null,
      builtWithDifferentModel: false,
      staleVsBriefs: false,
      hasBriefs: true,
      activeBuildJobId: null,
      ready: false,
      chaptersReviewed: 0,
      chaptersTotal: 0,
      windowCount: 0,
      ranSynthesis: false,
      ranContinuityReduce: false,
      failedWindows: 0,
    };
  }

  beforeEach(async () => {
    summaryReads = [];
    reviewReads = [];
    await TestBed.configureTestingModule({
      imports: [BookDashboardComponent],
      providers: [
        // The first-run orientation panel reads guides through GuidesService, which injects HttpClient.
        // Stubbed in EVERY TestBed in this file, not only those that render the panel: a missing
        // provider names the transitive dep (HttpClient), not the component that introduced it.
        { provide: GuidesService, useValue: { get: () => NEVER, list: () => NEVER } },
        { provide: JobRegistryService, useValue: jasmine.createSpyObj<JobRegistryService>('JobRegistryService', { track: undefined, jobByKindForBook$: of(null) }, { activeJobs$: of([]), jobs$: of([]) }) },
        {
          provide: BookService,
          useValue: jasmine.createSpyObj('BookService', {
            getProfile: NEVER,
            refreshProfile: NEVER,
            getById: NEVER,
          }),
        },
        // Transitive dep of the hosted writing-style row.
        { provide: StyleBaselineService, useValue: { getStyleBaselineStatus: () => NEVER, buildStyleBaseline: () => NEVER } },
        // Transitive dep of the hosted whole-book proofread row (NullInjector guard).
        { provide: BookProofreadService, useValue: { getStatus: () => NEVER, start: () => NEVER, cancel: () => NEVER } },
        {
          provide: BookSummaryService,
          useValue: {
            getBookSummaryStatus: () => trackedRead(summaryReads),
            buildBookSummary: () => NEVER,
          },
        },
        {
          provide: BookReviewService,
          useValue: {
            getReviewStatus: () => trackedRead(reviewReads),
            buildReview: () => NEVER,
            getReviewProgress: () => NEVER,
            getReviewFindings: () => NEVER,
            patchFindingStatus: () => NEVER,
          },
        },
        { provide: AnalysisProgressService, useValue: { pollBookSummaryProgress: () => NEVER } },
        {
          provide: ChapterSummaryService,
          useValue: {
            getChapterSummary: () => NEVER,
            updateChapterSummary: () => NEVER,
            rederiveChapterSummary: () => NEVER,
          },
        },
        // Transitive dep of the hosted character-register child.
        { provide: CharacterRegisterService, useValue: { getRegister: () => NEVER, applyEdits: () => NEVER } },
        {
          provide: AiTierService,
          useValue: {
            watch: () => NEVER,
            refresh: () => NEVER,
            get: () => NEVER,
            setTask: () => NEVER,
            setBookDefault: () => NEVER,
            clearTask: () => NEVER,
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(BookDashboardComponent);
    component = fixture.componentInstance;
    component.bookId = 'book-1';
    component.bookLanguage = 'he';
    fixture.detectChanges();
    // The review row (and with it the BookReview tier toggle) is hidden until a status arrives, so answer
    // the mount read. The summary read is deliberately left unanswered: this suite only counts and cancels it.
    reviewReads[reviewReads.length - 1].subject.next(notBuiltReview());
    fixture.detectChanges();
  });

  /** The book-DEFAULT toggle at the foot of the page. */
  function footToggle(): TierToggleComponent {
    const found = fixture.debugElement.query(By.css('.book-tier-default-card app-tier-toggle'));
    expect(found).withContext('the foot-of-page book default toggle').not.toBeNull();
    return found.componentInstance as TierToggleComponent;
  }

  /** The BookReview toggle mounted inside the review status row. */
  function reviewRowToggle(): TierToggleComponent {
    const found = fixture.debugElement.query(By.css('app-book-review-status-row app-tier-toggle'));
    expect(found).withContext('the BookReview toggle on the review row').not.toBeNull();
    return found.componentInstance as TierToggleComponent;
  }

  it('the FOOT (book default) toggle refreshes BOTH the summary and the review status', () => {
    const summaryBefore = summaryReads.length;
    const reviewBefore = reviewReads.length;

    footToggle().tierChanged.emit();

    expect(summaryReads.length).withContext('summary re-read exactly once').toBe(summaryBefore + 1);
    expect(reviewReads.length).withContext('review re-read exactly once').toBe(reviewBefore + 1);
  });

  it('the REVIEW ROW toggle refreshes BOTH statuses too, through the same handler', () => {
    const summaryBefore = summaryReads.length;
    const reviewBefore = reviewReads.length;

    reviewRowToggle().tierChanged.emit();

    expect(summaryReads.length)
      .withContext('the sibling row goes stale too: both flags read the same active model')
      .toBe(summaryBefore + 1);
    expect(reviewReads.length).toBe(reviewBefore + 1);
  });

  it('the tier-change re-read SUPERSEDES the in-flight status reads instead of racing them', () => {
    // The rows each have a read open from their own mount; that is the window under test.
    const openSummary = summaryReads[summaryReads.length - 1];
    const openReview = reviewReads[reviewReads.length - 1];
    expect(openSummary.cancelled).withContext('precondition').toBeFalse();
    expect(openReview.cancelled).withContext('precondition').toBeFalse();

    footToggle().tierChanged.emit();

    expect(openSummary.cancelled).withContext('the older summary read must be cancelled').toBeTrue();
    expect(openReview.cancelled).withContext('the older review read must be cancelled').toBeTrue();
    expect(summaryReads[summaryReads.length - 1]).not.toBe(openSummary);
    expect(reviewReads[reviewReads.length - 1]).not.toBe(openReview);
  });

  it('does not throw when a row is not mounted yet (the handler is view-child optional)', () => {
    (component as any).summaryRow = undefined;
    (component as any).reviewRow = undefined;
    expect(() => component.onTierChanged()).not.toThrow();
  });
});

/**
 * Book-scoped chrome i18n parity: the root container's direction and every dashboard-own string follow
 * [bookLanguage], like every CHILD component on the page. Locked in both directions (he and en).
 */
describe('BookDashboardComponent book-scoped chrome i18n parity', () => {
  let component: BookDashboardComponent;
  let fixture: ComponentFixture<BookDashboardComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [BookDashboardComponent],
      providers: [
        // The first-run orientation panel reads guides through GuidesService, which injects HttpClient.
        // Stubbed in EVERY TestBed in this file, not only those that render the panel: a missing
        // provider names the transitive dep (HttpClient), not the component that introduced it.
        { provide: GuidesService, useValue: { get: () => NEVER, list: () => NEVER } },
        { provide: JobRegistryService, useValue: jasmine.createSpyObj<JobRegistryService>('JobRegistryService', { track: undefined, jobByKindForBook$: of(null) }, { activeJobs$: of([]), jobs$: of([]) }) },
        {
          provide: BookService,
          useValue: jasmine.createSpyObj('BookService', {
            getProfile: NEVER, refreshProfile: NEVER, getById: NEVER,
          }),
        },
        { provide: StyleBaselineService, useValue: { getStyleBaselineStatus: () => NEVER, buildStyleBaseline: () => NEVER } },
        // Transitive dep of the hosted whole-book proofread row (NullInjector guard).
        { provide: BookProofreadService, useValue: { getStatus: () => NEVER, start: () => NEVER, cancel: () => NEVER } },
        { provide: BookSummaryService, useValue: { getBookSummaryStatus: () => NEVER, buildBookSummary: () => NEVER } },
        {
          provide: BookReviewService,
          useValue: {
            getReviewStatus: () => NEVER, buildReview: () => NEVER, getReviewProgress: () => NEVER,
            getReviewFindings: () => NEVER, patchFindingStatus: () => NEVER,
          },
        },
        { provide: AnalysisProgressService, useValue: { pollBookSummaryProgress: () => NEVER } },
        {
          provide: ChapterSummaryService,
          useValue: { getChapterSummary: () => NEVER, updateChapterSummary: () => NEVER, rederiveChapterSummary: () => NEVER },
        },
        // Transitive dep of the hosted character-register child.
        { provide: CharacterRegisterService, useValue: { getRegister: () => NEVER, applyEdits: () => NEVER } },
        {
          provide: AiTierService,
          useValue: {
            watch: () => NEVER, refresh: () => NEVER, get: () => NEVER,
            setTask: () => NEVER, setBookDefault: () => NEVER, clearTask: () => NEVER,
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(BookDashboardComponent);
    component = fixture.componentInstance;
    component.bookId = 'book-1';
  });

  /**
   * Derived from the real Hebrew map, so a key added to the maps is covered by the per-key suites below
   * without anyone editing this file. The list is only as complete as DASHBOARD_LABELS_HE itself; the
   * set-equality suite below is what ties the English map to it at runtime.
   */
  const ALL_KEYS = Object.keys(DASHBOARD_LABELS_HE) as DashboardLabelKey[];

  const HEBREW = /[\u0590-\u05FF]/;

  it('derives a non-empty key list (an empty derivation would pass every per-key loop vacuously)', () => {
    expect(ALL_KEYS.length).withContext('Object.keys(DASHBOARD_LABELS_HE) must not be empty').toBeGreaterThan(0);
  });

  it('holds the same key set in both language maps, in both directions', () => {
    const heKeys = Object.keys(DASHBOARD_LABELS_HE);
    const enKeys = Object.keys(DASHBOARD_LABELS_EN);
    const missingFromEn = heKeys.filter((k) => !enKeys.includes(k));
    const missingFromHe = enKeys.filter((k) => !heKeys.includes(k));

    expect(missingFromEn)
      .withContext(`keys in the Hebrew map with no English counterpart: ${missingFromEn.join(', ')}`)
      .toEqual([]);
    expect(missingFromHe)
      .withContext(`keys in the English map with no Hebrew counterpart: ${missingFromHe.join(', ')}`)
      .toEqual([]);
  });

  it('resolves every label in both languages, with no key falling back to the other language', () => {
    component.bookLanguage = 'he';
    const he = ALL_KEYS.map((k) => component.label(k));
    component.bookLanguage = 'en';
    const en = ALL_KEYS.map((k) => component.label(k));

    he.forEach((v, i) => {
      expect(v).withContext(`he label for "${ALL_KEYS[i]}" must be non-empty`).toBeTruthy();
      expect(HEBREW.test(v)).withContext(`he label for "${ALL_KEYS[i]}" must be Hebrew`).toBeTrue();
    });
    en.forEach((v, i) => {
      expect(v).withContext(`en label for "${ALL_KEYS[i]}" must be non-empty`).toBeTruthy();
      expect(HEBREW.test(v)).withContext(`en label for "${ALL_KEYS[i]}" must NOT contain Hebrew`).toBeFalse();
    });
  });

  it('carries no em-dash or en-dash in any user-facing string (project text rule)', () => {
    (['he', 'en'] as const).forEach((lang) => {
      component.bookLanguage = lang;
      ALL_KEYS.forEach((k) => {
        const v = component.label(k);
        expect(v.includes('\u2014')).withContext(`${lang}/${k} must not contain an em-dash`).toBeFalse();
        expect(v.includes('\u2013')).withContext(`${lang}/${k} must not contain an en-dash`).toBeFalse();
      });
    });
  });

  it('follows the BOOK language for direction, not a hardcoded rtl (the shipped defect)', () => {
    component.bookLanguage = 'en';
    expect(component.bookDir).toBe('ltr');
    component.bookLanguage = 'he';
    expect(component.bookDir).toBe('rtl');
    // An unset/unknown language stays Hebrew-default, matching the rest of the app.
    component.bookLanguage = null;
    expect(component.bookDir).toBe('rtl');
  });

  it('keeps reviewDir consistent with the dashboard direction', () => {
    component.bookLanguage = 'en';
    expect(component.reviewDir).toBe(component.bookDir);
    component.bookLanguage = 'he';
    expect(component.reviewDir).toBe(component.bookDir);
  });

  it('renders an English book with an ltr container and English chrome (no Hebrew in the DOM)', () => {
    component.bookLanguage = 'en';
    fixture.detectChanges();

    const root = fixture.nativeElement.querySelector('.book-dashboard') as HTMLElement;
    expect(root.getAttribute('dir')).toBe('ltr');

    const title = fixture.nativeElement.querySelector('.dashboard-title') as HTMLElement;
    expect(title.textContent).toContain('Book dashboard');
    expect(HEBREW.test(title.textContent ?? '')).withContext('English book must not render Hebrew chrome').toBeFalse();

    // There is no `.refresh-btn` to check a localized tooltip on; the English-chrome guarantee is carried
    // by the Export action and by the collapse headings, the header's remaining localized strings.
    expect(fixture.nativeElement.querySelector('.refresh-btn'))
      .withContext('the unmetered icon-only whole-book build must not come back')
      .toBeNull();
    const exportBtn = fixture.nativeElement.querySelector('[data-testid="dashboard-export-btn"]') as HTMLElement;
    expect(exportBtn.textContent?.trim()).toBe('Export');
    // `.settings-heading` is listed because the settings section is never collapsible, so its heading is
    // not a `.cs-title`; without it the heading would drop out of this i18n sweep.
    const headings = Array.from(
      fixture.nativeElement.querySelectorAll('app-collapsible-section .cs-title, .settings-heading')
    ) as HTMLElement[];
    expect(headings.length).withContext('the collapse headings are localized chrome too').toBeGreaterThan(0);
    expect(fixture.nativeElement.querySelector('.settings-heading')?.textContent?.trim())
      .withContext('the unwrapped settings heading is localized chrome too')
      .toBe('Settings');
    for (const h of headings) {
      expect(HEBREW.test(h.textContent ?? ''))
        .withContext(`English book must not render Hebrew section heading: ${h.textContent}`)
        .toBeFalse();
    }
  });

  it('renders a Hebrew book with an rtl container and Hebrew chrome', () => {
    component.bookLanguage = 'he';
    fixture.detectChanges();

    const root = fixture.nativeElement.querySelector('.book-dashboard') as HTMLElement;
    expect(root.getAttribute('dir')).toBe('rtl');

    const title = fixture.nativeElement.querySelector('.dashboard-title') as HTMLElement;
    expect(HEBREW.test(title.textContent ?? '')).toBeTrue();
  });
});

/**
 * The dashboard's own SERVER calls. Whole-book builds that thread a language into the server (it is
 * stamped onto ChunkSummary.Language and BookProfile.Language, so it is not display-only) live on the
 * status rows: the refreshProfile caller is the Book briefs row (asserted in
 * `book-summary-status-row.component.spec.ts`, describe 'Q4-A'). This component has nothing left to
 * thread a language into, so the one test here checks that a full mount issues exactly one BookService
 * call and no others.
 */
describe('BookDashboardComponent issues no extra whole-book server call, now that w5 and w7 removed its other two (c01 history)', () => {
  let component: BookDashboardComponent;
  let fixture: ComponentFixture<BookDashboardComponent>;
  let bookService: jasmine.SpyObj<BookService>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [BookDashboardComponent],
      providers: [
        // The first-run orientation panel reads guides through GuidesService, which injects HttpClient.
        // Stubbed in EVERY TestBed in this file, not only those that render the panel: a missing
        // provider names the transitive dep (HttpClient), not the component that introduced it.
        { provide: GuidesService, useValue: { get: () => NEVER, list: () => NEVER } },
        { provide: JobRegistryService, useValue: jasmine.createSpyObj<JobRegistryService>('JobRegistryService', { track: undefined, jobByKindForBook$: of(null) }, { activeJobs$: of([]), jobs$: of([]) }) },
        {
          provide: BookService,
          useValue: jasmine.createSpyObj('BookService', {
            getProfile: NEVER, refreshProfile: NEVER, getById: NEVER,
          }),
        },
        { provide: StyleBaselineService, useValue: { getStyleBaselineStatus: () => NEVER, buildStyleBaseline: () => NEVER } },
        // Transitive dep of the hosted whole-book proofread row (NullInjector guard).
        { provide: BookProofreadService, useValue: { getStatus: () => NEVER, start: () => NEVER, cancel: () => NEVER } },
        { provide: BookSummaryService, useValue: { getBookSummaryStatus: () => NEVER, buildBookSummary: () => NEVER } },
        {
          provide: BookReviewService,
          useValue: {
            getReviewStatus: () => NEVER, buildReview: () => NEVER, getReviewProgress: () => NEVER,
            getReviewFindings: () => NEVER, patchFindingStatus: () => NEVER,
          },
        },
        { provide: AnalysisProgressService, useValue: { pollBookSummaryProgress: () => NEVER } },
        {
          provide: ChapterSummaryService,
          useValue: { getChapterSummary: () => NEVER, updateChapterSummary: () => NEVER, rederiveChapterSummary: () => NEVER },
        },
        // Transitive dep of the hosted character-register child.
        { provide: CharacterRegisterService, useValue: { getRegister: () => NEVER, applyEdits: () => NEVER } },
        {
          provide: AiTierService,
          useValue: {
            watch: () => NEVER, refresh: () => NEVER, get: () => NEVER,
            setTask: () => NEVER, setBookDefault: () => NEVER, clearTask: () => NEVER,
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(BookDashboardComponent);
    component = fixture.componentInstance;
    bookService = TestBed.inject(BookService) as jasmine.SpyObj<BookService>;
    component.bookId = 'book-1';
  });

  /**
   * After a full mount the dashboard has issued exactly one BookService call, the profile GET, and no
   * build or ask call of its own. Language threading for every build call is asserted on the row that
   * issues it (see the describe doc comment).
   */
  it('issues no whole-book server call of its own beyond the profile read (w5 arrow + w7 ask, both gone)', () => {
    // No `bookLanguage` is set: setting an `@Input` field directly fires no `ngOnChanges`, and nothing
    // asserted here reads the language. `bookId` alone, set in `beforeEach`, drives `ngOnInit`'s load.
    fixture.detectChanges();

    expect(bookService.getProfile)
      .withContext('the profile read is the one server call this component still owns')
      .toHaveBeenCalledWith('book-1');
    expect(bookService.refreshProfile)
      .withContext('w5: the bare refresh arrow folded into the Book briefs build row')
      .not.toHaveBeenCalled();
    // That `BookService.ask` is gone is a fact about `BookService`, pinned in `book.service.spec.ts`: a
    // feature legitimately re-adding `ask()` should not turn a dashboard spec red.
  });
});

/**
 * The dashboard must watch bookLanguage, not just bookId, and must drop responses from the language it
 * has left behind.
 *
 * The book language is mutable in-session (BookService.update writes it; the editor binds
 * [bookLanguage]="book.language" off that same record). On a language switch the profile card must
 * reload, and the in-flight guard must include the language so a load started under one language is not
 * accepted after the switch.
 *
 * Every request here is driven through an rxjs Subject held OPEN across the assertions. of()/throwError()
 * resolve synchronously, which closes the in-flight window before the context can change.
 */
describe('BookDashboardComponent watches bookLanguage and drops stale responses (c02)', () => {
  let component: BookDashboardComponent;
  let fixture: ComponentFixture<BookDashboardComponent>;
  let bookService: jasmine.SpyObj<BookService>;
  /** One entry per getProfile / refreshProfile call, in issue order, each answerable on demand. */
  let profileLoads: Subject<BookProfileDto>[];
  let refreshes: Subject<BookProfileDto>[];

  function queued<T>(log: Subject<T>[]): Observable<T> {
    const subject = new Subject<T>();
    log.push(subject);
    return subject.asObservable();
  }

  function profileFor(genre: string): BookProfileDto {
    return { genre, synopsis: null, charactersJson: null, storyStructureJson: null } as unknown as BookProfileDto;
  }

  /** Rebind [bookLanguage] the way the host does: set the input, then run ngOnChanges (non-firstChange). */
  function switchLanguageTo(next: string): void {
    const previous = component.bookLanguage;
    component.bookLanguage = next;
    component.ngOnChanges({ bookLanguage: new SimpleChange(previous, next, false) });
  }

  beforeEach(async () => {
    profileLoads = [];
    refreshes = [];
    await TestBed.configureTestingModule({
      imports: [BookDashboardComponent],
      providers: [
        // The first-run orientation panel reads guides through GuidesService, which injects HttpClient.
        // Stubbed in EVERY TestBed in this file, not only those that render the panel: a missing
        // provider names the transitive dep (HttpClient), not the component that introduced it.
        { provide: GuidesService, useValue: { get: () => NEVER, list: () => NEVER } },
        { provide: JobRegistryService, useValue: jasmine.createSpyObj<JobRegistryService>('JobRegistryService', { track: undefined, jobByKindForBook$: of(null) }, { activeJobs$: of([]), jobs$: of([]) }) },
        {
          provide: BookService,
          useValue: jasmine.createSpyObj('BookService', {
            getProfile: NEVER, refreshProfile: NEVER, getById: NEVER,
          }),
        },
        { provide: StyleBaselineService, useValue: { getStyleBaselineStatus: () => NEVER, buildStyleBaseline: () => NEVER } },
        // Transitive dep of the hosted whole-book proofread row (NullInjector guard).
        { provide: BookProofreadService, useValue: { getStatus: () => NEVER, start: () => NEVER, cancel: () => NEVER } },
        { provide: BookSummaryService, useValue: { getBookSummaryStatus: () => NEVER, buildBookSummary: () => NEVER } },
        {
          provide: BookReviewService,
          useValue: {
            getReviewStatus: () => NEVER, buildReview: () => NEVER, getReviewProgress: () => NEVER,
            getReviewFindings: () => NEVER, patchFindingStatus: () => NEVER,
          },
        },
        { provide: AnalysisProgressService, useValue: { pollBookSummaryProgress: () => NEVER } },
        {
          provide: ChapterSummaryService,
          useValue: { getChapterSummary: () => NEVER, updateChapterSummary: () => NEVER, rederiveChapterSummary: () => NEVER },
        },
        // Transitive dep of the hosted character-register child.
        { provide: CharacterRegisterService, useValue: { getRegister: () => NEVER, applyEdits: () => NEVER } },
        {
          provide: AiTierService,
          useValue: {
            watch: () => NEVER, refresh: () => NEVER, get: () => NEVER,
            setTask: () => NEVER, setBookDefault: () => NEVER, clearTask: () => NEVER,
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(BookDashboardComponent);
    component = fixture.componentInstance;
    bookService = TestBed.inject(BookService) as jasmine.SpyObj<BookService>;
    bookService.getProfile.and.callFake(() => queued(profileLoads));
    bookService.refreshProfile.and.callFake(() => queued(refreshes));

    component.bookId = 'book-1';
    component.bookLanguage = 'he';
    // ngOnInit issues the first profile load under 'he'; it is left OPEN (the Subject never completes).
    fixture.detectChanges();
    expect(profileLoads.length).withContext('precondition: one profile load in flight under he').toBe(1);
  });

  it('treats a bookLanguage change like a book switch: resets own state and reloads the profile', () => {
    // Own state the user built up under the Hebrew book.
    component.reviewTab = 'bible';
    component.synopsisExpanded = true;
    component.expandedPlotNode = 'climax';

    switchLanguageTo('en');

    expect(component.reviewTab).withContext('a language switch must reset the dashboard-owned tab').toBe('findings');
    expect(component.synopsisExpanded).toBeFalse();
    expect(component.expandedPlotNode).toBeNull();
    expect(profileLoads.length)
      .withContext('the profile is language-keyed server content, so a language switch must reload it')
      .toBe(2);
  });

  it('does NOT reload on the FIRST bookLanguage binding (ngOnInit owns the one init load)', () => {
    component.ngOnChanges({ bookLanguage: new SimpleChange(undefined, 'he', true) });
    expect(profileLoads.length).toBe(1);
  });

  it('IGNORES a profile load response that resolves after the language switched (next handler)', () => {
    const staleLoad = profileLoads[0]; // issued under 'he'

    switchLanguageTo('en'); // resets, and issues the 'en' load which is still in flight
    expect(profileLoads.length).toBe(2);

    // The abandoned 'he' request finally answers.
    staleLoad.next(profileFor('HebrewGenre'));

    expect(component.profile)
      .withContext('a profile generated in the PREVIOUS language must never populate the card')
      .toBeNull();
    expect(component.loading)
      .withContext('the stale response cleared the CURRENT load latch: guard must run before the latch clear')
      .toBeTrue();

    // The guard is not over-broad: the load for the current language is still accepted.
    profileLoads[1].next(profileFor('EnglishGenre'));
    expect(component.profile?.genre).toBe('EnglishGenre');
    expect(component.loading).toBeFalse();
  });

  it('IGNORES a profile load ERROR that arrives after the language switched (error handler)', () => {
    const staleLoad = profileLoads[0];

    switchLanguageTo('en');

    staleLoad.error({ status: 500, message: 'he-side failure' });

    expect(component.error)
      .withContext('a failure from the abandoned language must not surface as the current error')
      .toBeNull();
    expect(component.loading)
      .withContext('the stale error cleared the CURRENT load latch: guard must run before the latch clear')
      .toBeTrue();
  });

  // The stale-response contract (guard before latch clear in the next and error handlers, and the switch
  // settling an abandoned request's latch) is asserted here for `loadProfile`; the refreshProfile caller,
  // the Book briefs row, asserts it against the same (book, language) key in
  // `book-summary-status-row.component.spec.ts`, describe 'Q4-A'.

  it('still drops a response abandoned by a bookId switch (the pre-existing axis stays guarded)', () => {
    const staleLoad = profileLoads[0];

    const previous = component.bookId;
    component.bookId = 'book-2';
    component.ngOnChanges({ bookId: new SimpleChange(previous, 'book-2', false) });

    staleLoad.next(profileFor('BookOneGenre'));

    expect(component.profile).withContext('book-1 content must not paint book-2').toBeNull();
    expect(component.loading).toBeTrue();
  });
});

/**
 * The localized error labels must actually render, never a transport string.
 *
 * BookService wraps nothing in catchError and the app registers no HttpInterceptor (app.config.ts calls
 * provideHttpClient() bare), so every error reaching the handlers is an HttpErrorResponse whose `message`
 * Angular ALWAYS generates non-empty. A `err.message || label` would never reach the label and would show
 * a raw English transport string inside a Hebrew right-to-left card.
 *
 * These specs use a REAL HttpErrorResponse rather than a hand-rolled object, so the `message` under test is
 * the one Angular actually produces; a precondition on every case asserts it is populated, which keeps the
 * block from passing vacuously against an empty-message error.
 *
 * Every request is answered through a Subject held open, and no bookId/language change happens between the
 * request and the error, so the stale guard at the top of each handler PASSES and the assertions really
 * reach the message line.
 *
 * The body cases assert the label wins over the SERVER STRING too: this API has no user-presentable error
 * body (every deliberate one is `{ error: "..." }` or a bare string, English-only, none with a `message`
 * field), so the card shows the label whatever the body is and the body stays in the console.
 */
describe('BookDashboardComponent surfaces localized error messages, not transport text (c03)', () => {
  let component: BookDashboardComponent;
  let fixture: ComponentFixture<BookDashboardComponent>;
  let bookService: jasmine.SpyObj<BookService>;
  let profileLoads: Subject<BookProfileDto>[];
  let refreshes: Subject<BookProfileDto>[];

  const PROFILE_URL = 'http://localhost:5114/api/books/book-1/profile';

  function queued<T>(log: Subject<T>[]): Observable<T> {
    const subject = new Subject<T>();
    log.push(subject);
    return subject.asObservable();
  }

  /**
   * The error Angular really delivers for a 500: `message` is generated by the HttpErrorResponse
   * constructor as "Http failure response for <url>: 500 Internal Server Error".
   */
  function transportFailure(url: string, body: unknown = null): HttpErrorResponse {
    const err = new HttpErrorResponse({ status: 500, statusText: 'Internal Server Error', url, error: body });
    expect(err.message)
      .withContext('precondition: Angular populates message, so the old left operand was always truthy')
      .toContain('Http failure response');
    return err;
  }

  /** Bring the component up in the given language with its init profile load in flight. */
  function startIn(language: string): void {
    component.bookId = 'book-1';
    component.bookLanguage = language;
    fixture.detectChanges();
    expect(profileLoads.length).withContext('precondition: one profile load in flight').toBe(1);
  }

  beforeEach(async () => {
    profileLoads = [];
    refreshes = [];
    await TestBed.configureTestingModule({
      imports: [BookDashboardComponent],
      providers: [
        // The first-run orientation panel reads guides through GuidesService, which injects HttpClient.
        // Stubbed in EVERY TestBed in this file, not only those that render the panel: a missing
        // provider names the transitive dep (HttpClient), not the component that introduced it.
        { provide: GuidesService, useValue: { get: () => NEVER, list: () => NEVER } },
        { provide: JobRegistryService, useValue: jasmine.createSpyObj<JobRegistryService>('JobRegistryService', { track: undefined, jobByKindForBook$: of(null) }, { activeJobs$: of([]), jobs$: of([]) }) },
        {
          provide: BookService,
          useValue: jasmine.createSpyObj('BookService', {
            getProfile: NEVER, refreshProfile: NEVER, getById: NEVER,
          }),
        },
        { provide: StyleBaselineService, useValue: { getStyleBaselineStatus: () => NEVER, buildStyleBaseline: () => NEVER } },
        // Transitive dep of the hosted whole-book proofread row (NullInjector guard).
        { provide: BookProofreadService, useValue: { getStatus: () => NEVER, start: () => NEVER, cancel: () => NEVER } },
        { provide: BookSummaryService, useValue: { getBookSummaryStatus: () => NEVER, buildBookSummary: () => NEVER } },
        {
          provide: BookReviewService,
          useValue: {
            getReviewStatus: () => NEVER, buildReview: () => NEVER, getReviewProgress: () => NEVER,
            getReviewFindings: () => NEVER, patchFindingStatus: () => NEVER,
          },
        },
        { provide: AnalysisProgressService, useValue: { pollBookSummaryProgress: () => NEVER } },
        {
          provide: ChapterSummaryService,
          useValue: { getChapterSummary: () => NEVER, updateChapterSummary: () => NEVER, rederiveChapterSummary: () => NEVER },
        },
        // Transitive dep of the hosted character-register child.
        { provide: CharacterRegisterService, useValue: { getRegister: () => NEVER, applyEdits: () => NEVER } },
        {
          provide: AiTierService,
          useValue: {
            watch: () => NEVER, refresh: () => NEVER, get: () => NEVER,
            setTask: () => NEVER, setBookDefault: () => NEVER, clearTask: () => NEVER,
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(BookDashboardComponent);
    component = fixture.componentInstance;
    bookService = TestBed.inject(BookService) as jasmine.SpyObj<BookService>;
    bookService.getProfile.and.callFake(() => queued(profileLoads));
    bookService.refreshProfile.and.callFake(() => queued(refreshes));
    // The handlers log the raw error for the developer surface; keep the Karma output readable and let the
    // diagnostic-preserved spec below assert on it.
    spyOn(console, 'error');
  });

  describe('loadProfile', () => {
    it('shows the Hebrew label, never the transport string, on a 500', () => {
      startIn('he');

      profileLoads[0].error(transportFailure(PROFILE_URL));

      expect(component.error).toBe('שגיאה בטעינת הפרופיל');
      expect(component.error).not.toContain('Http failure');
      expect(component.error).not.toContain('500');
    });

    it('shows the English label, never the transport string, on a 500', () => {
      startIn('en');

      profileLoads[0].error(transportFailure(PROFILE_URL));

      expect(component.error).toBe('Could not load the profile');
      expect(component.error).not.toContain('Http failure');
    });

    it('keeps the label even when the body carries the API error shape, which is English-only', () => {
      startIn('he');

      profileLoads[0].error(transportFailure(PROFILE_URL, { error: 'Server is shutting down; cannot start new build.' }));

      expect(component.error)
        .withContext('the API writes error bodies in English regardless of the request language')
        .toBe('שגיאה בטעינת הפרופיל');
    });

    it('falls back to the label when the body is a non-JSON string', () => {
      startIn('en');

      profileLoads[0].error(transportFailure(PROFILE_URL, 'Internal Server Error'));

      expect(component.error).toBe('Could not load the profile');
    });

    it('still renders the no-profile empty state on a 404 (the untouched branch)', () => {
      startIn('he');

      profileLoads[0].error(new HttpErrorResponse({ status: 404, statusText: 'Not Found', url: PROFILE_URL }));

      expect(component.profile).withContext('404 means no profile yet, not a failure').toBeNull();
      expect(component.error).withContext('the empty state must not render an error card').toBeNull();
      expect(component.loading).toBeFalse();
    });
  });
  // The `failureMessage` contract (always the localized label, never `err.message`, never a server body,
  // raw error to the console) is asserted by the loadProfile block above and the diagnostic case below.
  // The profile refresh failure is reported by the Book briefs row, covered in
  // `book-summary-status-row.component.spec.ts`.

  it('keeps the diagnostic on the developer surface: the raw error is logged, not shown', () => {
    startIn('he');
    const raw = transportFailure(PROFILE_URL);

    profileLoads[0].error(raw);

    expect(console.error)
      .withContext('the transport string is the only place the failed call status and URL are visible')
      .toHaveBeenCalledWith(jasmine.any(String), raw);
    expect(component.error).not.toContain(PROFILE_URL);
  });
});

/**
 * THE REAL TRANSITION, not a first mount: a book whose language changes while the dashboard stays
 * mounted and both status rows already hold a loaded status.
 *
 * The hosted rows reset their context from `ngOnChanges`, which runs INSIDE this component's
 * change-detection pass. The reset nulls the row's status, the row publishes it, and this host assigns a
 * new `spineSignals` object - a binding that `<app-stage-spine>` (declared ABOVE the rows in the template)
 * has already been checked against in the same pass.
 *
 * This does NOT throw NG0100: Angular's dev-mode verification pass compares with `devModeEqual`, which
 * treats any two non-iterable objects as equal, and `spineSignals` is an object. What is observable is the
 * write itself: the mounted spine is left holding an object the host has already replaced. That is what
 * these cases assert, plus the row-level rule (in the two row specs) that the publish must land outside
 * the pass, which keeps the first primitive the host derives from a row status from becoming a hard error.
 *
 * The `===` early-return in each row's status setter keeps a FIRST MOUNT quiet (null -> null does not
 * publish). These cases load a status first, so the reset is a real value change, and then drive the
 * switch the way the editor does.
 */
describe('BookDashboardComponent survives an in-session language change with loaded row statuses (c03)', () => {
  let component: BookDashboardComponent;
  let fixture: ComponentFixture<BookDashboardComponent>;
  /** One entry per hosted-row status GET, in issue order, each answerable on demand. */
  let summaryStatusReads: Subject<BookSummaryStatusDto>[];
  let reviewStatusReads: Subject<BookReviewStatusDto>[];

  function queued<T>(log: Subject<T>[]): Observable<T> {
    const subject = new Subject<T>();
    log.push(subject);
    return subject.asObservable();
  }

  function summaryStatus(language: string): BookSummaryStatusDto {
    return {
      bookId: 'book-1', language, totalChapters: 3, builtChapters: 3, staleCount: 0,
      hasSummary: true, ready: true, lastUpdatedAt: new Date().toISOString(),
      builtWithDifferentModel: false, summaryCoversBuiltChapters: true, activeBuildJobId: null,
      chaptersToBuild: 0, estimatedSeconds: 0, estimatedUsd: null,
    };
  }

  function reviewStatus(language: string): BookReviewStatusDto {
    return {
      bookId: 'book-1', language, hasReview: true, findingCount: 4, openFindingCount: 4,
      resolvedFindingCount: 0, lastUpdatedAt: new Date().toISOString(), builtWithDifferentModel: false,
      staleVsBriefs: false, hasBriefs: true, activeBuildJobId: null, ready: true,
      chaptersReviewed: 3, chaptersTotal: 3, windowCount: 0, ranSynthesis: false,
      ranContinuityReduce: false, failedWindows: 0,
    };
  }

  /** Rebind [bookLanguage] the way the editor host does: set the input, then run ngOnChanges. */
  function switchLanguageTo(next: string): void {
    const previous = component.bookLanguage;
    component.bookLanguage = next;
    component.ngOnChanges({ bookLanguage: new SimpleChange(previous, next, false) });
  }

  beforeEach(async () => {
    summaryStatusReads = [];
    reviewStatusReads = [];
    await TestBed.configureTestingModule({
      imports: [BookDashboardComponent],
      providers: [
        // The first-run orientation panel reads guides through GuidesService, which injects HttpClient.
        // Stubbed in EVERY TestBed in this file, not only those that render the panel: a missing
        // provider names the transitive dep (HttpClient), not the component that introduced it.
        { provide: GuidesService, useValue: { get: () => NEVER, list: () => NEVER } },
        { provide: JobRegistryService, useValue: jasmine.createSpyObj<JobRegistryService>('JobRegistryService', { track: undefined, jobByKindForBook$: of(null) }, { activeJobs$: of([]), jobs$: of([]) }) },
        {
          provide: BookService,
          useValue: jasmine.createSpyObj('BookService', {
            getProfile: NEVER, refreshProfile: NEVER, getById: NEVER,
          }),
        },
        { provide: StyleBaselineService, useValue: { getStyleBaselineStatus: () => NEVER, buildStyleBaseline: () => NEVER } },
        // Transitive dep of the hosted whole-book proofread row (NullInjector guard).
        { provide: BookProofreadService, useValue: { getStatus: () => NEVER, start: () => NEVER, cancel: () => NEVER } },
        {
          provide: BookSummaryService,
          useValue: {
            getBookSummaryStatus: () => queued(summaryStatusReads),
            buildBookSummary: () => NEVER,
          },
        },
        {
          provide: BookReviewService,
          useValue: {
            getReviewStatus: () => queued(reviewStatusReads), buildReview: () => NEVER,
            getReviewProgress: () => NEVER, getReviewFindings: () => NEVER, patchFindingStatus: () => NEVER,
          },
        },
        { provide: AnalysisProgressService, useValue: { pollBookSummaryProgress: () => NEVER } },
        {
          provide: ChapterSummaryService,
          useValue: { getChapterSummary: () => NEVER, updateChapterSummary: () => NEVER, rederiveChapterSummary: () => NEVER },
        },
        { provide: CharacterRegisterService, useValue: { getRegister: () => NEVER, applyEdits: () => NEVER } },
        {
          provide: AiTierService,
          useValue: {
            watch: () => NEVER, refresh: () => NEVER, get: () => NEVER,
            setTask: () => NEVER, setBookDefault: () => NEVER, clearTask: () => NEVER,
          },
        },
      ],
    }).compileComponents();

    localStorage.removeItem('pd:dashboard-collapse:book-1');
    fixture = TestBed.createComponent(BookDashboardComponent);
    component = fixture.componentInstance;
    component.bookId = 'book-1';
    component.bookLanguage = 'he';
    fixture.detectChanges();
  });

  afterEach(() => {
    localStorage.removeItem('pd:dashboard-collapse:book-1');
  });

  /** Answer both hosted rows' Hebrew status reads OUTSIDE a change-detection pass, as real HTTP does. */
  function loadHebrewStatuses(): void {
    expect(summaryStatusReads.length)
      .withContext('precondition: the mounted briefs row issued its status read')
      .toBe(1);
    expect(reviewStatusReads.length)
      .withContext('precondition: the mounted review row issued its status read')
      .toBe(1);
    summaryStatusReads[0].next(summaryStatus('he'));
    reviewStatusReads[0].next(reviewStatus('he'));
    fixture.detectChanges();
    expect(component.spineSignals.summary)
      .withContext('precondition: the spine holds the briefs payload, so the reset is a real value change')
      .not.toBeNull();
    expect(component.spineSignals.review)
      .withContext('precondition: the spine holds the review payload, so the reset is a real value change')
      .not.toBeNull();
  }

  it('leaves the mounted spine holding the signals the host actually has, not an object superseded mid-pass', () => {
    loadHebrewStatuses();

    switchLanguageTo('en');
    fixture.detectChanges();

    const spine = fixture.debugElement.query(By.css('app-stage-spine'))
      .componentInstance as { signals: unknown };
    expect(spine.signals)
      .withContext('a row that publishes from ngOnChanges rewrites this binding after the spine was checked against it')
      .toBe(component.spineSignals);

    // The verification half of a dev-mode tick, run explicitly (the fixture's detectChanges() does not run
    // it in this Angular version). It tolerates an object-to-object change, so it cannot catch the defect
    // above on its own; it guards the day a primitive above the rows derives from a row status.
    expect(() => fixture.checkNoChanges()).not.toThrow();
  });

  it('leaves the spine describing the NEW language rather than the previous one', async () => {
    loadHebrewStatuses();

    switchLanguageTo('en');
    fixture.detectChanges();
    // The deferred publish drains on the microtask queue, i.e. after the pass that would have thrown.
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.spineSignals.summary)
      .withContext('the Hebrew briefs payload must not survive into the English page')
      .toBeNull();
    expect(component.spineSignals.review)
      .withContext('the Hebrew review payload must not survive into the English page')
      .toBeNull();
    expect(summaryStatusReads.length)
      .withContext('the row re-read its status for the new language')
      .toBe(2);
    expect(reviewStatusReads.length).toBe(2);
  });

  /**
   * The English answers land after the switch: the spine must end up describing them. Proves the deferred
   * reset publish cannot clobber a status that arrives before it drains (it re-reads the row's CURRENT
   * status rather than replaying the null it was scheduled with).
   */
  it('publishes the NEW language status even when it answers before the deferred reset drains', async () => {
    loadHebrewStatuses();

    switchLanguageTo('en');
    fixture.detectChanges();
    summaryStatusReads[1].next(summaryStatus('en'));
    reviewStatusReads[1].next(reviewStatus('en'));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.spineSignals.summary?.language)
      .withContext('a stale null from the context reset must never overwrite the answer for the new language')
      .toBe('en');
    expect(component.spineSignals.review?.language).toBe('en');
  });
});

describe('BookDashboardComponent finding 19: the chapter breakdown reads an explicit kind allowlist', () => {
  let component: BookDashboardComponent;
  let fixture: ComponentFixture<BookDashboardComponent>;
  let activeJobs$: BehaviorSubject<TrackedJob[]>;

  function job(overrides: Partial<TrackedJob> = {}): TrackedJob {
    return {
      id: 'j', kind: 'proofread', bookId: 'book-1', scopeLabel: 'פרק', titleHe: 'הגהה', titleEn: 'Proofread',
      status: 'running', percent: 10, completedChunks: null, totalChunks: null, chunkClock: EMPTY_CHUNK_CLOCK,
      message: '', startedAt: '', updatedAt: '', ...overrides,
    };
  }

  beforeEach(async () => {
    // A live BehaviorSubject, held open, so a test can push a second snapshot AFTER the component has
    // already mounted and subscribed (as RegistryStub.pushActive does in editor-page.component.spec.ts).
    activeJobs$ = new BehaviorSubject<TrackedJob[]>([]);
    await TestBed.configureTestingModule({
      imports: [BookDashboardComponent],
      providers: [
        // The first-run orientation panel reads guides through GuidesService, which injects HttpClient.
        // Stubbed in EVERY TestBed in this file, not only those that render the panel: a missing
        // provider names the transitive dep (HttpClient), not the component that introduced it.
        { provide: GuidesService, useValue: { get: () => NEVER, list: () => NEVER } },
        { provide: JobRegistryService, useValue: jasmine.createSpyObj<JobRegistryService>('JobRegistryService', { track: undefined, jobByKindForBook$: of(null) }, { activeJobs$, jobs$: of([]) }) },
        {
          provide: BookService,
          useValue: jasmine.createSpyObj('BookService', { getProfile: NEVER, refreshProfile: NEVER, getById: NEVER }),
        },
        { provide: StyleBaselineService, useValue: { getStyleBaselineStatus: () => NEVER, buildStyleBaseline: () => NEVER } },
        // Transitive dep of the hosted whole-book proofread row (NullInjector guard).
        { provide: BookProofreadService, useValue: { getStatus: () => NEVER, start: () => NEVER, cancel: () => NEVER } },
        { provide: BookSummaryService, useValue: { getBookSummaryStatus: () => NEVER, buildBookSummary: () => NEVER } },
        {
          provide: BookReviewService,
          useValue: {
            getReviewStatus: () => NEVER, buildReview: () => NEVER, getReviewProgress: () => NEVER,
            getReviewFindings: () => NEVER, patchFindingStatus: () => NEVER,
          },
        },
        { provide: AnalysisProgressService, useValue: { pollBookSummaryProgress: () => NEVER } },
        {
          provide: ChapterSummaryService,
          useValue: { getChapterSummary: () => NEVER, updateChapterSummary: () => NEVER, rederiveChapterSummary: () => NEVER },
        },
        { provide: CharacterRegisterService, useValue: { getRegister: () => NEVER, applyEdits: () => NEVER } },
        {
          provide: AiTierService,
          useValue: { watch: () => NEVER, refresh: () => NEVER, get: () => NEVER, setTask: () => NEVER, setBookDefault: () => NEVER, clearTask: () => NEVER },
        },
      ],
    }).compileComponents();

    localStorage.removeItem('pd:dashboard-collapse:book-1');
    fixture = TestBed.createComponent(BookDashboardComponent);
    component = fixture.componentInstance;
    component.bookId = 'book-1';
    component.bookLanguage = 'he';
    component.chapters = [
      { id: 'ch-1', title: 'One', partName: null, order: 0, wordCount: 10, updatedAt: '' },
      { id: 'ch-2', title: 'Two', partName: null, order: 1, wordCount: 10, updatedAt: '' },
    ];
    fixture.detectChanges();
  });

  /**
   * Today only `proofread` carries a `chapterId` (`analysisJobToSource` in `job-registry.model.ts`
   * hardcodes `kind: 'proofread'`; the book-level reattach sources never set one), so a NON-proofread
   * kind carrying a chapterId does not occur yet. It is the scenario `CHAPTER_SCOPED_KINDS` guards
   * against: a future kind that starts carrying a chapterId. The reader must check the kind, not the bare
   * presence of `chapterId` (the twin of the regression test in editor-page.component.spec.ts).
   */
  it('ignores a chapterId on a job whose kind is not in CHAPTER_SCOPED_KINDS', () => {
    activeJobs$.next([
      job({ id: 'j-1', kind: 'proofread', chapterId: 'ch-1' }),
      job({ id: 'j-2', kind: 'style-baseline', titleHe: 'סגנון', titleEn: 'Style', chapterId: 'ch-2' }),
    ]);

    const running = component.spineSignals.chapters?.filter(c => c.running).map(c => c.chapterId);
    expect(running).toEqual(['ch-1']);
  });

  it('c03: a whole-book run\'s CHILD (parentJobId set) still lights its own chapter', () => {
    // The Activity Center and the dock fold a child into its parent; this per-chapter reader must not.
    activeJobs$.next([
      job({ id: 'BP1', kind: 'book-proofread', titleHe: 'הגהת ספר שלם', titleEn: 'Whole-book proofread' }),
      job({ id: 'child-2', kind: 'proofread', analysisType: 'Proofread', chapterId: 'ch-2', parentJobId: 'BP1' }),
    ]);

    const running = component.spineSignals.chapters?.filter(c => c.running).map(c => c.chapterId);
    expect(running).toEqual(['ch-2']);
  });
});

// The panel itself is pinned by `first-run-orientation.component.spec.ts`. What is pinned HERE is the
// half the page owns and the panel cannot see: WHEN it is offered, that a dismissal is permanent and per
// book, that the re-open affordance survives that dismissal, and that a status which has not arrived is
// never read as "no builds".
describe('BookDashboardComponent w6: first-run orientation', () => {
  let component: BookDashboardComponent;
  let fixture: ComponentFixture<BookDashboardComponent>;
  /**
   * The two status reads the hosted rows issue, as Subjects that stay OPEN. Reassignable, because a
   * Subject that has errored is dead and the retry path re-subscribes; the service stubs read the
   * variable at call time, so a fresh Subject assigned before a retry is the one that retry gets.
   */
  let summaryStatus$: Subject<BookSummaryStatusDto>;
  let reviewStatus$: Subject<BookReviewStatusDto>;

  function w6Summary(overrides: Partial<BookSummaryStatusDto> = {}): BookSummaryStatusDto {
    return {
      bookId: 'book-1', language: 'he', totalChapters: 2, builtChapters: 0, staleCount: 0,
      hasSummary: false, ready: false, lastUpdatedAt: null, builtWithDifferentModel: false,
      summaryCoversBuiltChapters: true, activeBuildJobId: null, chaptersToBuild: 2,
      estimatedSeconds: 0, estimatedUsd: null, ...overrides,
    };
  }

  function w6Review(overrides: Partial<BookReviewStatusDto> = {}): BookReviewStatusDto {
    return {
      bookId: 'book-1', language: 'he', hasReview: false, findingCount: 0, openFindingCount: 0,
      resolvedFindingCount: 0, lastUpdatedAt: null, builtWithDifferentModel: false,
      staleVsBriefs: false, hasBriefs: false, activeBuildJobId: null, ready: false,
      chaptersReviewed: 0, chaptersTotal: 2, windowCount: 0, ranSynthesis: false,
      ranContinuityReduce: false, failedWindows: 0, ...overrides,
    };
  }

  /** Deliver both statuses, which is what unlocks the orientation decision. */
  function landStatuses(summary = w6Summary(), review = w6Review()): void {
    component.onSummaryStatusChange(summary);
    component.onReviewStatusChange(review);
    fixture.detectChanges();
  }

  function panel() {
    return fixture.debugElement.query(By.css('[data-testid="first-run-orientation"]'));
  }

  function reopenBtn(): HTMLElement {
    return fixture.debugElement.query(By.css('[data-testid="dashboard-orientation-btn"]'))
      .nativeElement as HTMLElement;
  }

  beforeEach(async () => {
    localStorage.removeItem(orientationStorageKey('book-1'));
    localStorage.removeItem(orientationStorageKey('book-2'));
    summaryStatus$ = new Subject<BookSummaryStatusDto>();
    reviewStatus$ = new Subject<BookReviewStatusDto>();

    await TestBed.configureTestingModule({
      imports: [BookDashboardComponent],
      providers: [
        { provide: GuidesService, useValue: { get: () => NEVER, list: () => NEVER } },
        { provide: JobRegistryService, useValue: jasmine.createSpyObj<JobRegistryService>('JobRegistryService', { track: undefined, jobByKindForBook$: of(null) }, { activeJobs$: of([]), jobs$: of([]) }) },
        {
          provide: BookService,
          useValue: jasmine.createSpyObj('BookService', { getProfile: NEVER, refreshProfile: NEVER, getById: NEVER }),
        },
        { provide: StyleBaselineService, useValue: { getStyleBaselineStatus: () => NEVER, buildStyleBaseline: () => NEVER } },
        // Transitive dep of the hosted whole-book proofread row (NullInjector guard).
        { provide: BookProofreadService, useValue: { getStatus: () => NEVER, start: () => NEVER, cancel: () => NEVER } },
        // An un-fed Subject behaves exactly like the NEVER these were: the read is issued and stays
        // outstanding, which is the state every test below that does not touch it relies on.
        { provide: BookSummaryService, useValue: { getBookSummaryStatus: () => summaryStatus$, buildBookSummary: () => NEVER } },
        {
          provide: BookReviewService,
          useValue: {
            getReviewStatus: () => reviewStatus$, buildReview: () => NEVER, getReviewProgress: () => NEVER,
            getReviewFindings: () => NEVER, patchFindingStatus: () => NEVER,
          },
        },
        { provide: AnalysisProgressService, useValue: { pollBookSummaryProgress: () => NEVER } },
        {
          provide: ChapterSummaryService,
          useValue: { getChapterSummary: () => NEVER, updateChapterSummary: () => NEVER, rederiveChapterSummary: () => NEVER },
        },
        { provide: CharacterRegisterService, useValue: { getRegister: () => NEVER, applyEdits: () => NEVER } },
        {
          provide: AiTierService,
          useValue: {
            watch: () => NEVER, refresh: () => NEVER, get: () => NEVER,
            setTask: () => NEVER, setBookDefault: () => NEVER, clearTask: () => NEVER,
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(BookDashboardComponent);
    component = fixture.componentInstance;
    component.bookId = 'book-1';
    component.bookLanguage = 'he';
    component.chapters = [];
    fixture.detectChanges();
  });

  afterEach(() => {
    localStorage.removeItem(orientationStorageKey('book-1'));
    localStorage.removeItem(orientationStorageKey('book-2'));
  });

  it('offers the panel on a first visit to a book with no builds', () => {
    expect(panel()).withContext('nothing may be decided before the statuses land').toBeNull();

    landStatuses();

    expect(panel()).toBeTruthy();
  });

  /**
   * THE NULL RULE, the same one the spine derives its stages by: a status that has not arrived is the
   * ABSENCE of an answer, never the answer "nothing is built". Judging first-run off an unarrived payload
   * would flash the panel over a fully built book on every page load.
   */
  it('decides nothing while either status is still unknown', () => {
    component.onSummaryStatusChange(w6Summary());
    fixture.detectChanges();
    expect(panel()).withContext('one status is not both').toBeNull();

    component.onReviewStatusChange(w6Review());
    fixture.detectChanges();
    expect(panel()).toBeTruthy();
  });

  // A read that FAILED is not a read that has not answered: if a status row publishes nothing on a
  // failed GET, the host's payload stays null and the decision defers forever, which renders exactly
  // like a decided-closed one.
  //
  // These drive the REAL rows over Subjects held OPEN across the assertions. A synchronous `of()` or
  // `throwError()` would collapse the window under test: one half has answered, the other has not, and
  // the second half ends in a failure instead of an answer.

  it('resolves the decision when a status read FAILS, instead of deferring it forever', () => {
    reviewStatus$.next(w6Review());
    fixture.detectChanges();
    expect(component.orientationDecided)
      .withContext('the briefs read is still outstanding, so there is nothing to decide from')
      .toBeFalse();

    summaryStatus$.error(new HttpErrorResponse({ status: 500, statusText: 'Server Error' }));
    fixture.detectChanges();

    expect(component.orientationDecided)
      .withContext('the briefs read is OVER and it failed, so the question has its answer')
      .toBeTrue();
    expect(panel())
      .withContext('and the answer is NOT offered: an unreadable book may well be a built one')
      .toBeNull();
  });

  /** The review row is the worse half: it renders nothing on a failed read, so it is silent on both ends. */
  it('resolves the decision when it is the REVIEW read that fails', () => {
    summaryStatus$.next(w6Summary());
    fixture.detectChanges();
    expect(component.orientationDecided).toBeFalse();

    reviewStatus$.error(new HttpErrorResponse({ status: 500, statusText: 'Server Error' }));
    fixture.detectChanges();

    expect(component.orientationDecided).toBeTrue();
    expect(panel()).toBeNull();
  });

  /**
   * The other direction: a read that has simply not come back yet still decides nothing. The window is
   * held open by an un-fed Subject for the whole assertion, as a slow network holds it open.
   */
  it('still defers while a status is merely outstanding, and resolves when it lands', () => {
    reviewStatus$.next(w6Review());
    fixture.detectChanges();

    expect(component.orientationDecided)
      .withContext('an outstanding read is the ABSENCE of an answer, never the answer "nothing is built"')
      .toBeFalse();
    expect(panel()).toBeNull();

    summaryStatus$.next(w6Summary());
    fixture.detectChanges();

    expect(component.orientationDecided).toBeTrue();
    expect(panel()).withContext('both halves answered, and both say untouched').toBeTruthy();
  });

  /**
   * The not-offered answer taken on an unreadable half is PROVISIONAL: it was taken under a fault the
   * row offers a retry for, so resolving the decision must not stop a later retry from re-taking it.
   */
  it('re-takes the decision when the failed read is retried and answers', () => {
    reviewStatus$.next(w6Review());
    summaryStatus$.error(new HttpErrorResponse({ status: 500, statusText: 'Server Error' }));
    fixture.detectChanges();
    expect(panel()).toBeNull();

    // The briefs row's own retry control re-issues the same read; give it a live Subject to land on.
    summaryStatus$ = new Subject<BookSummaryStatusDto>();
    component.summaryRow!.loadBookSummaryStatus();
    summaryStatus$.next(w6Summary());
    fixture.detectChanges();

    expect(panel())
      .withContext('the retry answered, and it says the book is untouched: this IS a first run')
      .toBeTruthy();
  });

  it('does not offer the panel on a book that already has briefs', () => {
    landStatuses(w6Summary({ hasSummary: true }), w6Review());
    expect(panel()).withContext('briefs exist, so this is not a first run').toBeNull();
  });

  it('does not offer the panel on a book whose review exists', () => {
    landStatuses(w6Summary(), w6Review({ hasReview: true }));
    expect(panel()).toBeNull();
  });

  /**
   * It does not vanish under the author because a build they started while reading it finished. Builds
   * take minutes and the panel must survive them.
   */
  it('stays open once offered, even after the book gains a build', () => {
    landStatuses();
    expect(panel()).toBeTruthy();

    landStatuses(w6Summary({ hasSummary: true }), w6Review({ hasBriefs: true }));

    expect(panel()).toBeTruthy();
  });

  it('dismisses permanently, per book, and remembers it in storage', () => {
    landStatuses();
    expect(panel()).toBeTruthy();

    component.onOrientationDismissed();
    fixture.detectChanges();

    expect(panel()).toBeNull();
    expect(localStorage.getItem(orientationStorageKey('book-1'))).toBe('1');
  });

  it('does not offer the panel again on a book that was already dismissed', () => {
    localStorage.setItem(orientationStorageKey('book-1'), '1');

    landStatuses();

    expect(panel()).toBeNull();
  });

  /**
   * The re-open control must stay discoverable: it is in the header, in every state, and it works after a
   * permanent dismissal.
   */
  it('keeps a visible re-open affordance, and it works after the dismissal', () => {
    landStatuses();
    component.onOrientationDismissed();
    fixture.detectChanges();
    expect(panel()).toBeNull();

    expect(reopenBtn()).withContext('the re-open control must survive the dismissal').toBeTruthy();
    reopenBtn().click();
    fixture.detectChanges();

    expect(panel()).toBeTruthy();
  });

  it('shows the re-open affordance even before any status has landed', () => {
    expect(panel()).toBeNull();
    expect(reopenBtn()).toBeTruthy();
    expect(reopenBtn().textContent!.trim().length).toBeGreaterThan(0);
  });

  /** A second book is a second first run: the flag is keyed per book and the decision is re-taken. */
  it('re-decides on a book switch, so a dismissal on one book does not silence another', () => {
    landStatuses();
    component.onOrientationDismissed();
    fixture.detectChanges();
    expect(panel()).toBeNull();

    component.bookId = 'book-2';
    component.ngOnChanges({ bookId: new SimpleChange('book-1', 'book-2', false) });
    fixture.detectChanges();
    expect(panel()).withContext('undecided until the new book answers').toBeNull();

    landStatuses(w6Summary({ bookId: 'book-2' }), w6Review({ bookId: 'book-2' }));

    expect(panel()).toBeTruthy();
  });

  it('raises ONE output for both guide entry points, carrying the book language', () => {
    const opened: { guideId: string; lang: string }[] = [];
    component.openGuide.subscribe(e => opened.push(e));

    component.onOpenGuide('workflow-overview');
    component.onSpineOpenGuide(stageGuideLink('briefs'));

    expect(opened).toEqual([
      { guideId: 'workflow-overview', lang: 'he' },
      { guideId: 'book-setup-and-intelligence', lang: 'he' },
    ]);
  });

  it('opens a guide in an ENGLISH book in English, leaving the reader default alone', () => {
    const opened: { guideId: string; lang: string }[] = [];
    component.bookLanguage = 'en';
    component.openGuide.subscribe(e => opened.push(e));

    component.onSpineOpenGuide(stageGuideLink('export'));

    expect(opened).toEqual([{ guideId: 'export', lang: 'en' }]);
  });

  // A citation chip's focus request must land on a real surface, not stop at the book page. The
  // assertions are on the mechanisms the dashboard already owns (the review-mode output, the review
  // tab, the open tokens): a chip must not open a second way of doing something a surface already owns.

  describe('a citation chip asked for a surface', () => {
    let focus: BookSurfaceFocusService;
    let switched: number;

    beforeEach(() => {
      focus = TestBed.inject(BookSurfaceFocusService);
      switched = 0;
      component.switchToReview.subscribe(() => switched++);
    });

    it('the FINDINGS ledger: review mode, the findings tab', () => {
      component.reviewTab = 'bible';
      focus.request({ target: 'findings' });
      expect(switched).toBe(1);
      expect(component.reviewTab).toBe('findings');
    });

    it('the BOOK BRIEF: review mode, the Story Bible tab beside the ledger', () => {
      component.reviewTab = 'findings';
      focus.request({ target: 'story-bible' });
      expect(switched).toBe(1);
      expect(component.reviewTab).toBe('bible');
    });

    it('the per-chapter BRIEFS: review mode, and the collapsed section is asked to open', () => {
      const before = component.inputsOpenToken;
      focus.request({ target: 'chapter-briefs' });
      expect(switched).toBe(1);
      expect(component.inputsOpenToken).toBe(before + 1);
    });

    it('the character REGISTER: review mode, and its collapsed section is asked to open', () => {
      const before = component.registerOpenToken;
      focus.request({ target: 'register' });
      expect(switched).toBe(1);
      expect(component.registerOpenToken).toBe(before + 1);
    });

    it('a STATUS: review mode, for every one of the three stages', () => {
      for (const stage of ['summary', 'review', 'style-baseline'] as const) {
        focus.request({ target: 'status', stage });
      }
      expect(switched).toBe(3);
    });

    it('a CHAPTER is not this component\'s to answer, so it does nothing here', () => {
      // A chapter's text lives in the editor; the host consumes that one before it reaches the service.
      const tab = component.reviewTab;
      focus.request({ target: 'chapter', chapterOrder: 6 });
      expect(switched).toBe(0);
      expect(component.reviewTab).toBe(tab);
    });

    it('stops listening once destroyed, so a torn-down dashboard cannot be driven', () => {
      component.ngOnDestroy();
      focus.request({ target: 'findings' });
      expect(switched).toBe(0);
    });
  });

  // The deep link has to land on the FIRST (cold) click. When the dashboard is not mounted yet at the
  // click, a scroll measured against the not-yet-built page is pushed out from under the anchor by the
  // arriving content, even with the mode switch, open token and anchor all right.
  //
  // THESE TESTS DRIVE THE WINDOW RATHER THAN COLLAPSING IT. The profile GET is a Subject held OPEN
  // across the assertions, so "the content is still arriving" is a state each case OCCUPIES. A
  // synchronous `of()` would deliver every byte before the request was made, which lets a broken
  // one-shot scroll pass: it lands correctly whenever the page is already complete (the second click).
  describe('c01: a cold deep link lands on the surface it cites', () => {
    let focus: BookSurfaceFocusService;
    let profile$: Subject<BookProfileDto>;

    /** What one scrollIntoView call saw at the moment it was made. */
    interface ScrollObservation {
      /** Total rendered height of the scroll container - the number late content moves. */
      height: number;
      /** Whether the held-open profile had already rendered its cards. */
      contentLanded: boolean;
      /** Whether the character register's collapsed section was already unfolded. */
      registerExpanded: boolean;
    }

    beforeEach(() => {
      // The outer fixture already spent its init load against the default NEVER, so build a fresh
      // dashboard whose profile GET is a Subject this spec owns.
      fixture.destroy();
      profile$ = new Subject<BookProfileDto>();
      (TestBed.inject(BookService).getProfile as jasmine.Spy).and.returnValue(profile$.asObservable());
      fixture = TestBed.createComponent(BookDashboardComponent);
      component = fixture.componentInstance;
      component.bookId = 'book-1';
      component.bookLanguage = 'he';
      fixture.detectChanges();
      focus = TestBed.inject(BookSurfaceFocusService);
    });

    /**
     * A profile rich enough that rendering it REALLY changes the page's height: the four cards replace a
     * one-line loading hint. Karma runs a real Chrome and the TestBed applies this component's own
     * styles, so the heights recorded below are measured layout, not a stubbed number.
     */
    function loadedProfile(): BookProfileDto {
      return {
        genre: 'מתח',
        synopsis: 'סינופסיס ארוך למדי. '.repeat(40),
        charactersJson: JSON.stringify({
          characters: [
            { name: 'רות', role: 'protagonist', description: 'תיאור ארוך של הדמות הראשית. '.repeat(10) },
            { name: 'דן', role: 'antagonist', description: 'תיאור ארוך של היריב. '.repeat(10) },
          ],
          relationships: [{ from: 'רות', to: 'דן', type: 'יריבות', description: 'סכסוך' }],
        }),
        storyStructureJson: null,
      } as unknown as BookProfileDto;
    }

    /**
     * Record what every scrollIntoView on `anchor` saw. The ordering property the fix guarantees is
     * stated in terms of these observations: the FIRST request is made after the openToken expansion has
     * been applied, and the LAST request is made against a page that already carries the late content
     * (a strictly greater container height).
     */
    function watchAnchor(anchor: 'findingsAnchor' | 'registerAnchor'): ScrollObservation[] {
      const seen: ScrollObservation[] = [];
      const el = (component as unknown as Record<string, { nativeElement: HTMLElement }>)[anchor].nativeElement;
      const root = fixture.nativeElement as HTMLElement;
      spyOn(el, 'scrollIntoView').and.callFake(() => {
        seen.push({
          height: (root.querySelector('.book-dashboard') as HTMLElement).scrollHeight,
          contentLanded: !!root.querySelector('.overview-card'),
          registerExpanded: !!root.querySelector('[data-testid="collapse-body-character-register"]'),
        });
      });
      return seen;
    }

    it('the FINDINGS ledger: the scroll is re-asserted once the page\'s late content has landed', () => {
      const seen = watchAnchor('findingsAnchor');

      focus.request({ target: 'findings' });
      fixture.detectChanges();

      // The cold click still scrolls straight away - a deep link must not feel deferred - but it is
      // scrolling a page that is still a skeleton, which is exactly the measured defect.
      expect(seen.length).withContext('the cold click must scroll at once').toBe(1);
      expect(seen[0].contentLanded)
        .withContext('the held-open profile has deliberately NOT arrived yet').toBeFalse();

      // The load lands. The profile is one of several late arrivals on the live page (status rows,
      // spine, orientation panel, ledger, register, baseline row) and the one a TestBed can hold open
      // deterministically.
      profile$.next(loadedProfile());
      fixture.detectChanges();

      expect(fixture.nativeElement.querySelector('.overview-card'))
        .withContext('the content really did land').not.toBeNull();
      expect(seen.length)
        .withContext('arriving content must re-aim the scroll, not silently invalidate it')
        .toBeGreaterThan(1);
      const last = seen[seen.length - 1];
      expect(last.contentLanded)
        .withContext('the LAST scroll must be measured against the loaded page').toBeTrue();
      expect(last.height)
        .withContext('and against a taller page than the first scroll saw').toBeGreaterThan(seen[0].height);
    });

    it('the character REGISTER: its collapsed section is unfolded BEFORE the first scroll is measured', () => {
      // This target is strictly worse than `findings`, and this is why: its openToken expansion is
      // applied on the change-detection pass AFTER the request, so a scroll taken inline with the
      // request is measured against a page that is still missing the height the unfolded section adds.
      const seen = watchAnchor('registerAnchor');
      expect(fixture.nativeElement.querySelector('[data-testid="collapse-body-character-register"]'))
        .withContext('the register section starts folded, which is the whole difficulty').toBeNull();

      focus.request({ target: 'register' });
      fixture.detectChanges();

      expect(seen.length).toBe(1);
      expect(seen[0].registerExpanded)
        .withContext('expansion must be ordered BEFORE the first measurement').toBeTrue();

      profile$.next(loadedProfile());
      fixture.detectChanges();

      expect(seen.length)
        .withContext('and the late content must re-aim it too').toBeGreaterThan(1);
      expect(seen[seen.length - 1].height)
        .withContext('the last scroll must see a taller page than the first').toBeGreaterThan(seen[0].height);
    });

    it('a book switch drops the held scroll, so the NEXT book\'s arriving content is not scrolled by '
      + 'the previous book\'s chip', () => {
      const seen = watchAnchor('findingsAnchor');
      focus.request({ target: 'findings' });
      fixture.detectChanges();
      expect(seen.length).toBe(1);

      // The editor switches book in place; resetOwnState() drops the previous book's transient state.
      const previous = component.bookId;
      component.bookId = 'book-2';
      component.ngOnChanges({ bookId: new SimpleChange(previous, 'book-2', false) });

      // Book 2's profile arrives on the re-issued GET (the same Subject stub) and grows the page.
      profile$.next(loadedProfile());
      fixture.detectChanges();

      expect(fixture.nativeElement.querySelector('.overview-card')).not.toBeNull();
      expect(seen.length)
        .withContext('a focus is a gesture about ONE book and must not survive the switch').toBe(1);
    });

    it('the correction window is BOUNDED, so content arriving long afterwards is not scrolled', fakeAsync(() => {
      const seen = watchAnchor('findingsAnchor');
      focus.request({ target: 'findings' });
      fixture.detectChanges();
      expect(seen.length).toBe(1);

      // Past the ceiling. Nothing was waiting on this timer - the scroll above already happened - it
      // only stops the page from re-aiming at a surface the author asked for in another context.
      tick(5000);
      profile$.next(loadedProfile());
      fixture.detectChanges();

      expect(fixture.nativeElement.querySelector('.overview-card')).not.toBeNull();
      expect(seen.length)
        .withContext('past the ceiling the window is closed and must not re-aim the scroll').toBe(1);
      flush();
    }));
  });
});

/**
 * The dashboard has no ask card, only a pointer to Show. Show is the ask surface; the pointer
 * is deliberately NOT a second ask box: it is a sentence and a button that opens the dock.
 *
 * Everything here is asserted against the RENDERED dashboard rather than against the component's
 * fields, because "the handler is deleted" and "the affordance is off the screen" are different
 * claims and only the second one is the removal. Both languages and both directions, since the
 * dashboard is book-scoped chrome.
 *
 * The pointer renders only once a profile has loaded, so this TestBed answers `getProfile` rather than
 * leaving it open the way most suites in this file do.
 */
describe('BookDashboardComponent - the ask card is gone and Show is pointed to (w7)', () => {
  let component: BookDashboardComponent;
  let fixture: ComponentFixture<BookDashboardComponent>;
  let overlays: AppOverlayService;

  const profile = {
    genre: 'Fantasy',
    synopsis: null,
    charactersJson: null,
    storyStructureJson: null,
  } as unknown as BookProfileDto;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [BookDashboardComponent],
      providers: [
        { provide: GuidesService, useValue: { get: () => NEVER, list: () => NEVER } },
        {
          provide: JobRegistryService,
          useValue: jasmine.createSpyObj<JobRegistryService>('JobRegistryService', { track: undefined, jobByKindForBook$: of(null) }, { activeJobs$: of([]), jobs$: of([]) }),
        },
        {
          provide: BookService,
          useValue: jasmine.createSpyObj('BookService', { getProfile: of(profile), refreshProfile: NEVER, getById: NEVER }),
        },
        { provide: StyleBaselineService, useValue: { getStyleBaselineStatus: () => NEVER, buildStyleBaseline: () => NEVER } },
        // Transitive dep of the hosted whole-book proofread row (NullInjector guard).
        { provide: BookProofreadService, useValue: { getStatus: () => NEVER, start: () => NEVER, cancel: () => NEVER } },
        { provide: BookSummaryService, useValue: { getBookSummaryStatus: () => NEVER, buildBookSummary: () => NEVER } },
        {
          provide: BookReviewService,
          useValue: {
            getReviewStatus: () => NEVER, buildReview: () => NEVER, getReviewProgress: () => NEVER,
            getReviewFindings: () => NEVER, patchFindingStatus: () => NEVER,
          },
        },
        { provide: AnalysisProgressService, useValue: { pollBookSummaryProgress: () => NEVER } },
        {
          provide: ChapterSummaryService,
          useValue: { getChapterSummary: () => NEVER, updateChapterSummary: () => NEVER, rederiveChapterSummary: () => NEVER },
        },
        { provide: CharacterRegisterService, useValue: { getRegister: () => NEVER, applyEdits: () => NEVER } },
        {
          provide: AiTierService,
          useValue: {
            watch: () => NEVER, refresh: () => NEVER, get: () => NEVER,
            setTask: () => NEVER, setBookDefault: () => NEVER, clearTask: () => NEVER,
          },
        },
      ],
    }).compileComponents();

    // The REAL dock state owner, so "the button opens Show" is a fact about the surface the launcher
    // opens rather than about a spy nobody reads.
    overlays = TestBed.inject(AppOverlayService);

    fixture = TestBed.createComponent(BookDashboardComponent);
    component = fixture.componentInstance;
    component.bookId = 'book-1';
    component.bookLanguage = 'he';
    component.chapters = [];
    fixture.detectChanges();
  });

  afterEach(() => {
    localStorage.removeItem(orientationStorageKey('book-1'));
  });

  it('renders no ask card, and no free-text input in the region the ask card used to occupy', () => {
    // A RENDERED precondition, not a component-state one: a template that drew nothing at all below
    // the `@else` would still satisfy `component.profile` being truthy, so assert the pointer region
    // actually rendered something. `.show-pointer-card` is that region.
    const region = fixture.debugElement.query(By.css('.show-pointer-card'));
    expect(region)
      .withContext('precondition: the profile-loaded branch actually rendered the region the card stood in')
      .toBeTruthy();

    // Scoped to that region rather than swept over the whole fixture: a fixture-wide query would also
    // catch an unrelated input elsewhere on the page (the character register, for instance) and fail
    // this test while naming the ask card.
    expect(region.query(By.css('.ask-card')))
      .withContext('the ask card is removed')
      .toBeNull();
    expect(region.query(By.css('.ask-input')))
      .withContext('its question input is removed')
      .toBeNull();
    expect(region.query(By.css('input[type="text"]')))
      .withContext('the ask card\'s former region has no free-text input left in it')
      .toBeNull();
  });

  // No test asserts the ask card's strings are absent from the language maps: DASHBOARD_LABELS_HE/EN
  // are typed `Record<DashboardLabelKey, string>` over a closed union, so a leftover retired key is
  // already a compile error.

  it('renders the Show pointer in Hebrew, right to left', () => {
    const card = fixture.debugElement.query(By.css('.show-pointer-card'));
    expect(card).withContext('the pointer must stand where the ask card stood').toBeTruthy();

    expect(card.query(By.css('.show-pointer-title')).nativeElement.textContent.trim())
      .toBe(SHOW_POINTER_STRINGS_HE.title);
    expect(card.query(By.css('.show-pointer-body')).nativeElement.textContent.trim())
      .toBe(SHOW_POINTER_STRINGS_HE.dashboardBody);

    const button = card.query(By.css('.show-pointer-btn'));
    expect(button.nativeElement.textContent.trim()).toBe(SHOW_POINTER_STRINGS_HE.open);
    expect(button.nativeElement.getAttribute('aria-label')).toBe(SHOW_POINTER_STRINGS_HE.openAria);

    expect(fixture.debugElement.query(By.css('.book-dashboard')).nativeElement.getAttribute('dir'))
      .withContext('a Hebrew book renders the page, and so the pointer, right to left')
      .toBe('rtl');
  });

  it('renders the Show pointer in English, left to right', () => {
    component.bookLanguage = 'en';
    fixture.detectChanges();

    const card = fixture.debugElement.query(By.css('.show-pointer-card'));
    expect(card.query(By.css('.show-pointer-title')).nativeElement.textContent.trim())
      .toBe(SHOW_POINTER_STRINGS_EN.title);
    expect(card.query(By.css('.show-pointer-body')).nativeElement.textContent.trim())
      .toBe(SHOW_POINTER_STRINGS_EN.dashboardBody);

    expect(fixture.debugElement.query(By.css('.book-dashboard')).nativeElement.getAttribute('dir'))
      .toBe('ltr');
  });

  it('opens the dock on the assistant tab, and does not block the page it was used from', () => {
    expect(overlays.isOpen).withContext('precondition: the dock starts closed').toBeFalse();

    fixture.debugElement.query(By.css('.show-pointer-btn')).nativeElement.click();

    expect(overlays.isOpen).withContext('the pointer must OPEN Show, not merely name it').toBeTrue();
    expect(overlays.activeTab).toBe('assistant');
    // Not a modal, not a takeover: the dashboard is still mounted and still rendering its own content.
    expect(fixture.debugElement.query(By.css('.overview-card'))).toBeTruthy();
  });

  // The SAME pointer content sits in two slots (here, and the analysis panel). One shared string set must
  // not read two different ways: here it is a card-level h4 and a quiet outline button, not a peer of the
  // page <h3> title with a filled-primary button (the strongest call to action on the page).

  it('uses an h4 heading, a peer of the settings row\'s heading, not h3 (C9)', () => {
    const card = fixture.debugElement.query(By.css('.show-pointer-card'));
    const heading = card.query(By.css('.show-pointer-title')).nativeElement as HTMLElement;
    expect(heading.tagName.toLowerCase())
      .withContext('the pointer is one card among several, not a second page title; .settings-heading, the sibling section heading further down this page, is h4')
      .toBe('h4');
  });

  it('gives the button the quiet outline weight, not the filled-primary CTA style (C9)', () => {
    const button = fixture.debugElement.query(By.css('.show-pointer-btn')).nativeElement as HTMLElement;
    const style = getComputedStyle(button);
    expect(parseFloat(style.borderWidth))
      .withContext('a quiet outline button carries a visible border; the filled-primary style this replaces used border: none, making a pointer to a discovery surface the strongest CTA on the dashboard')
      .toBeGreaterThan(0);
  });
});
