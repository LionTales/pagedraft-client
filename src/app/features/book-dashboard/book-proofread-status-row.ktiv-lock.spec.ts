/**
 * The row's spelling-mode control is locked from the start POST to the run's terminal, because the API reads
 * the mode as each unit of the run is merged. The style service answers here, so the toggle renders and the
 * lock is read off the DOM. Every request is a Subject held open.
 */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SimpleChange } from '@angular/core';
import { NEVER, BehaviorSubject, Observable, ReplaySubject, Subject, of } from 'rxjs';
import { distinctUntilChanged, map } from 'rxjs/operators';

import { BookProofreadStatusRowComponent } from './book-proofread-status-row.component';
import { AiTierService } from '../../core/services/ai-tier.service';
import { BookProofreadService } from '../../core/services/book-proofread.service';
import { HebrewStyleService } from '../../core/services/hebrew-style.service';
import { JobRegistryService, TrackedJob } from '../../core/services/job-registry.service';
import { BookProofreadStatusDto, StartBookProofreadResponse } from '../../core/models/book-proofread';
import { BookHebrewStyleDto, HebrewKtivMode } from '../../core/models/book';
import { RUN_STRINGS_EN, RUN_STRINGS_HE } from '../../core/i18n/run-strings';
import { EMPTY_CHUNK_CLOCK } from '../../core/utils/chunk-eta';

function makeStatus(overrides: Partial<BookProofreadStatusDto> = {}): BookProofreadStatusDto {
  return {
    activeJobId: null,
    chaptersWithText: 3,
    chaptersWithActiveProofread: 0,
    chaptersStale: 0,
    lastRunAt: null,
    plannedChapters: 3,
    estimatedChunks: 6,
    estimatedSeconds: 240,
    forcePlannedChapters: 3,
    forceEstimatedChunks: 6,
    forceEstimatedSeconds: 240,
    unreliableChapters: [],
    ...overrides,
  };
}

function makeJob(overrides: Partial<TrackedJob> = {}): TrackedJob {
  return {
    id: 'BP1',
    kind: 'book-proofread',
    bookId: 'book-1',
    scopeLabel: 'הספר כולו',
    titleHe: 'הגהת ספר שלם',
    titleEn: 'Whole-book proofread',
    status: 'running',
    percent: 0,
    completedChunks: 0,
    totalChunks: 3,
    chunkClock: EMPTY_CHUNK_CLOCK,
    message: '',
    startedAt: '2026-10-11T10:00:00Z',
    updatedAt: '2026-10-11T10:00:00Z',
    ...overrides,
  };
}

function style(overrides: Partial<BookHebrewStyleDto> = {}): BookHebrewStyleDto {
  return {
    hebrewKtivMode: null,
    effectiveKtivMode: 'academy-male',
    defaultKtivMode: 'academy-male',
    appliesToBook: true,
    ktivModeChangedAt: null,
    ...overrides,
  };
}

class FakeRegistry {
  readonly jobs = new BehaviorSubject<TrackedJob[]>([]);

  track(_kind: string, bookId: string, jobId: string): void {
    if (!this.jobs.value.some(j => j.id === jobId)) {
      this.jobs.next([...this.jobs.value, makeJob({ id: jobId, bookId })]);
    }
  }

  jobById$(jobId: string): Observable<TrackedJob | null> {
    return this.jobs.pipe(map(js => js.find(j => j.id === jobId) ?? null), distinctUntilChanged());
  }

  set(job: TrackedJob): void {
    this.jobs.next([...this.jobs.value.filter(j => j.id !== job.id), job]);
  }
}

/** One shared answer per book; each write is held open until the spec answers it, and lands whatever its caller does. */
class FakeHebrewStyleService {
  readonly answer$ = new BehaviorSubject<BookHebrewStyleDto | null>(style());
  readonly writes: { mode: HebrewKtivMode | null; reply: Subject<BookHebrewStyleDto> }[] = [];
  private readonly landed = new Subject<string>();
  readonly landed$ = this.landed.asObservable();

  watch(): Observable<BookHebrewStyleDto | null> {
    return this.answer$;
  }

  retryRead(): void {}

  readState(): Observable<{ failed: boolean; reading: boolean }> {
    return of({ failed: false, reading: false });
  }

  setMode(bookId: string, mode: HebrewKtivMode | null): Observable<BookHebrewStyleDto> {
    const reply = new Subject<BookHebrewStyleDto>();
    this.writes.push({ mode, reply });
    const outcome = new ReplaySubject<BookHebrewStyleDto>(1);
    reply.subscribe({
      next: v => { this.answer$.next(v); this.landed.next(bookId); outcome.next(v); outcome.complete(); },
      error: e => outcome.error(e),
    });
    return outcome.asObservable();
  }
}

describe('BookProofreadStatusRowComponent: the spelling mode is locked while the run starts or runs', () => {
  let fixture: ComponentFixture<BookProofreadStatusRowComponent>;
  let component: BookProofreadStatusRowComponent;
  let registry: FakeRegistry;
  let hebrewStyle: FakeHebrewStyleService;
  let statusCalls: Array<Subject<BookProofreadStatusDto>>;
  let startCalls: Array<Subject<StartBookProofreadResponse>>;

  beforeEach(async () => {
    registry = new FakeRegistry();
    hebrewStyle = new FakeHebrewStyleService();
    statusCalls = [];
    startCalls = [];
    const service = {
      getStatus: () => {
        const s = new Subject<BookProofreadStatusDto>();
        statusCalls.push(s);
        return s.asObservable();
      },
      start: () => {
        const s = new Subject<StartBookProofreadResponse>();
        startCalls.push(s);
        return s.asObservable();
      },
      cancel: () => new Subject<unknown>().asObservable(),
    };
    await TestBed.configureTestingModule({
      imports: [BookProofreadStatusRowComponent],
      providers: [
        { provide: HebrewStyleService, useValue: hebrewStyle },
        { provide: AiTierService, useValue: { reread: () => NEVER } },
        { provide: BookProofreadService, useValue: service },
        { provide: JobRegistryService, useValue: registry },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(BookProofreadStatusRowComponent);
    component = fixture.componentInstance;
  });

  function init(bookId = 'book-1', lang: 'he' | 'en' = 'he'): void {
    const previous = component.bookId;
    component.bookId = bookId;
    component.bookLanguage = lang;
    component.chapterCount = 3;
    component.chaptersWithText = 3;
    component.ngOnChanges({
      bookId: new SimpleChange(previous, bookId, previous === null),
      bookLanguage: new SimpleChange(null, lang, true),
    });
    fixture.detectChanges();
  }

  function answerStatus(status: BookProofreadStatusDto): void {
    statusCalls[statusCalls.length - 1].next(status);
    fixture.detectChanges();
  }

  const el = (testId: string, f: ComponentFixture<unknown> = fixture): HTMLElement | null =>
    f.nativeElement.querySelector(`[data-testid="${testId}"]`);
  const box = (f: ComponentFixture<unknown> = fixture) => el('ktiv-mode-checkbox', f) as HTMLInputElement;
  const locked = (f: ComponentFixture<unknown> = fixture) => box(f).disabled && el('ktiv-mode-locked', f) !== null;

  /** idle -> consent -> confirm; the start POST stays open. */
  function confirmStart(): void {
    el('bpr-start')!.click();
    answerStatus(makeStatus());
    el('bpr-consent-confirm')!.click();
    fixture.detectChanges();
  }

  function startRunning(): void {
    init();
    answerStatus(makeStatus());
    confirmStart();
    startCalls[startCalls.length - 1].next({
      jobId: 'BP1', started: true, skippedFresh: 0, plannedChapters: 3, estimatedChunks: 6, estimatedSeconds: 240,
    });
    fixture.detectChanges();
  }

  describe('the row state matrix', () => {
    it('idle: unlocked', () => {
      init();
      answerStatus(makeStatus());
      expect(box().disabled).toBeFalse();
      expect(el('ktiv-mode-locked')).toBeNull();
    });

    it('the status read behind the consent in flight: unlocked (no run exists yet)', () => {
      init();
      answerStatus(makeStatus());
      el('bpr-start')!.click();
      fixture.detectChanges();
      expect(component.preparingConsent).toBeTrue();
      expect(box().disabled).toBeFalse();
    });

    it('the consent open: unlocked (a mode chosen before the confirm covers the whole run)', () => {
      init();
      answerStatus(makeStatus());
      el('bpr-start')!.click();
      answerStatus(makeStatus());
      expect(el('bpr-consent')).not.toBeNull();
      expect(box().disabled).toBeFalse();
    });

    it('the start POST in flight: locked, with the reason', () => {
      init();
      answerStatus(makeStatus());
      confirmStart();
      expect(el('bpr-starting')).not.toBeNull();
      expect(locked()).toBeTrue();
      expect(el('ktiv-mode-locked')!.textContent!.trim()).toBe(RUN_STRINGS_HE.ktivLockedWholeBookRun);
    });

    it('an English book renders no control, so there is nothing to lock', () => {
      init('book-1', 'en');
      answerStatus(makeStatus());
      confirmStart();
      expect(el('bpr-starting')).not.toBeNull();
      expect(el('ktiv-mode-checkbox')).toBeNull();
      expect(RUN_STRINGS_EN.ktivLockedWholeBookRun.length).toBeGreaterThan(0);
    });

    it('running: locked', () => {
      startRunning();
      expect(el('bpr-running')).not.toBeNull();
      expect(locked()).toBeTrue();
    });

    it('a run found by the status read: locked', () => {
      init();
      answerStatus(makeStatus({ activeJobId: 'BP9' }));
      expect(el('bpr-running')).not.toBeNull();
      expect(locked()).toBeTrue();
    });

    it('a run whose poll was lost, awaiting its status verdict: still locked', () => {
      startRunning();
      registry.set(makeJob({ status: 'failed', endedBy: 'poll-error' }));
      fixture.detectChanges();
      expect(el('bpr-running')).not.toBeNull();
      expect(locked()).toBeTrue();
    });

    it('the start POST fails: unlocked', () => {
      init();
      answerStatus(makeStatus());
      confirmStart();
      startCalls[0].error(new Error('500'));
      fixture.detectChanges();
      expect(el('bpr-error')).not.toBeNull();
      expect(box().disabled).toBeFalse();
    });

    it('the start answers nothing to do: unlocked', () => {
      init();
      answerStatus(makeStatus());
      confirmStart();
      startCalls[0].next({
        jobId: '00000000-0000-0000-0000-000000000000', started: false, skippedFresh: 3, plannedChapters: 0,
        estimatedChunks: 0, estimatedSeconds: 0,
      });
      fixture.detectChanges();
      expect(box().disabled).toBeFalse();
    });
  });

  for (const status of ['succeeded', 'failed', 'canceled'] as const) {
    it(`the run ends ${status}: unlocked, and the reason is gone`, () => {
      startRunning();
      registry.set(makeJob({ status }));
      fixture.detectChanges();
      expect(el('bpr-running')).toBeNull();
      expect(box().disabled).toBeFalse();
      expect(el('ktiv-mode-locked')).toBeNull();
    });
  }

  it('a save in flight when the run starts: the box stays disabled through the landing, shows the new mode, and the row runs', () => {
    init();
    answerStatus(makeStatus());
    box().checked = false;
    box().dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(hebrewStyle.writes.map(w => w.mode)).toEqual(['as-written']);

    confirmStart();
    startCalls[0].next({
      jobId: 'BP1', started: true, skippedFresh: 0, plannedChapters: 3, estimatedChunks: 6, estimatedSeconds: 240,
    });
    fixture.detectChanges();
    expect(locked()).toBeTrue();
    expect(box().getAttribute('aria-busy')).toBe('true');

    hebrewStyle.writes[0].reply.next(style({ hebrewKtivMode: 'as-written', effectiveKtivMode: 'as-written' }));
    fixture.detectChanges();

    expect(el('bpr-running')).not.toBeNull();
    expect(box().checked).toBeFalse();
    expect(box().getAttribute('aria-busy')).toBe('false');
    expect(locked()).toBeTrue();
    expect(el('ktiv-mode-save-error')).toBeNull();
  });

  it('the book changes during the run: the new book is unlocked unless its own status names a run', () => {
    startRunning();
    init('book-2');
    expect(el('ktiv-mode-checkbox')).toBeNull();
    answerStatus(makeStatus());
    expect(box().disabled).toBeFalse();

    init('book-3');
    answerStatus(makeStatus({ activeJobId: 'BP3' }));
    expect(locked()).toBeTrue();
  });

  it('the run starts with the info panel pinned open: it stays open beside the stated reason', () => {
    init();
    answerStatus(makeStatus());
    el('ktiv-mode-info')!.click();
    fixture.detectChanges();

    confirmStart();

    expect(locked()).toBeTrue();
    expect(el('ktiv-mode-info-popover')!.classList).toContain('open');
  });

  it('two rows for one book: the second locks once its status names the run, and both unlock at its terminal', () => {
    startRunning();
    const second = TestBed.createComponent(BookProofreadStatusRowComponent);
    second.componentInstance.bookId = 'book-1';
    second.componentInstance.bookLanguage = 'he';
    second.componentInstance.chapterCount = 3;
    second.componentInstance.chaptersWithText = 3;
    second.componentInstance.ngOnChanges({
      bookId: new SimpleChange(null, 'book-1', true),
      bookLanguage: new SimpleChange(null, 'he', true),
    });
    second.detectChanges();
    statusCalls[statusCalls.length - 1].next(makeStatus({ activeJobId: 'BP1' }));
    second.detectChanges();
    expect(locked(second)).toBeTrue();
    expect(locked()).toBeTrue();

    registry.set(makeJob({ status: 'succeeded', completedChunks: 3 }));
    fixture.detectChanges();
    second.detectChanges();
    expect(box().disabled).toBeFalse();
    expect(box(second).disabled).toBeFalse();
    second.destroy();
  });

  it('teardown during the run throws nothing, and a remount on the live run is locked again', () => {
    startRunning();
    expect(() => fixture.destroy()).not.toThrow();
    expect(() => registry.set(makeJob({ completedChunks: 1 }))).not.toThrow();

    const again = TestBed.createComponent(BookProofreadStatusRowComponent);
    again.componentInstance.bookId = 'book-1';
    again.componentInstance.bookLanguage = 'he';
    again.componentInstance.chapterCount = 3;
    again.componentInstance.chaptersWithText = 3;
    again.componentInstance.ngOnChanges({
      bookId: new SimpleChange(null, 'book-1', true),
      bookLanguage: new SimpleChange(null, 'he', true),
    });
    again.detectChanges();
    statusCalls[statusCalls.length - 1].next(makeStatus({ activeJobId: 'BP1' }));
    again.detectChanges();
    expect(locked(again)).toBeTrue();
    again.destroy();
  });
});
