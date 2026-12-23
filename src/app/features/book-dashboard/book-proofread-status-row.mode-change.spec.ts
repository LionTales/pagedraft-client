/**
 * The whole-book row after a spelling-mode save lands. The server's plan and status ignore the mode, so the
 * row itself says the covered chapters follow the previous mode, in place of "nothing to do", and offers the
 * forced run. Expectations follow the component's docblock rule: the note shows while the book has coverage
 * and no run is starting or running; a forced run the start reports this row created (`created: true`) that
 * ends done, with no save landing after its start, clears it, as do a book change and destroy. A forced start
 * answered `created: false`, or with no `created` at all, never clears it. Every request and `landed$` is a
 * Subject held open.
 */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SimpleChange } from '@angular/core';
import { BehaviorSubject, NEVER, Observable, Subject } from 'rxjs';
import { distinctUntilChanged, map } from 'rxjs/operators';

import { BookProofreadStatusRowComponent } from './book-proofread-status-row.component';
import { AiTierService } from '../../core/services/ai-tier.service';
import { BookProofreadService } from '../../core/services/book-proofread.service';
import { BookService } from '../../core/services/book.service';
import { HebrewStyleService } from '../../core/services/hebrew-style.service';
import { JobRegistryService, TrackedJob } from '../../core/services/job-registry.service';
import { BookProofreadStatusDto, StartBookProofreadResponse } from '../../core/models/book-proofread';
import { BookHebrewStyleDto, HebrewKtivMode } from '../../core/models/book';
import { PROOFREAD_STRINGS_EN, PROOFREAD_STRINGS_HE } from '../../core/i18n/proofread-strings';
import { EMPTY_CHUNK_CLOCK } from '../../core/utils/chunk-eta';

/** A status read; the plan fields are what the server's planner would say for the counts given. */
function makeStatus(overrides: Partial<BookProofreadStatusDto> = {}): BookProofreadStatusDto {
  const counts = {
    activeJobId: null,
    chaptersWithText: 3,
    chaptersWithActiveProofread: 0,
    chaptersStale: 0,
    lastRunAt: null,
    ...overrides,
  };
  const fresh = Math.max(0, counts.chaptersWithActiveProofread - counts.chaptersStale);
  const planned = Math.max(0, counts.chaptersWithText - fresh);
  return {
    ...counts,
    plannedChapters: planned,
    estimatedChunks: planned * 2,
    estimatedSeconds: planned * 80,
    forcePlannedChapters: counts.chaptersWithText,
    forceEstimatedChunks: counts.chaptersWithText * 2,
    forceEstimatedSeconds: counts.chaptersWithText * 80,
    unreliableChapters: [],
    ...overrides,
  };
}

/** Every chapter covered and unchanged: a normal run plans nothing. */
const ALL_FRESH = { chaptersWithActiveProofread: 3 };
/** One chapter covered, two still due. */
const NOT_ALL_FRESH = { chaptersWithActiveProofread: 1 };

function makeJob(overrides: Partial<TrackedJob> = {}): TrackedJob {
  return {
    id: 'BP1',
    kind: 'book-proofread',
    bookId: 'book-1',
    scopeLabel: 'book',
    titleHe: 'book',
    titleEn: 'book',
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

interface Harness {
  fixture: ComponentFixture<BookProofreadStatusRowComponent>;
  component: BookProofreadStatusRowComponent;
  registry: FakeRegistry;
  statusCalls: Array<Subject<BookProofreadStatusDto>>;
  startCalls: Array<{ force: boolean; reply: Subject<StartBookProofreadResponse> }>;
}

function proofreadServiceFake(h: Pick<Harness, 'statusCalls' | 'startCalls'>) {
  return {
    getStatus: () => {
      const s = new Subject<BookProofreadStatusDto>();
      h.statusCalls.push(s);
      return s.asObservable();
    },
    start: (_bookId: string, _language: string, force: boolean) => {
      const reply = new Subject<StartBookProofreadResponse>();
      h.startCalls.push({ force, reply });
      return reply.asObservable();
    },
    startFailed: () => {
      const reply = new Subject<StartBookProofreadResponse>();
      h.startCalls.push({ force: false, reply });
      return reply.asObservable();
    },
    cancel: () => new Subject<unknown>().asObservable(),
  };
}

/** `created` undefined leaves the field off the answer, as an API that predates it sends. */
function startResponse(jobId: string, created?: boolean): StartBookProofreadResponse {
  const resp: StartBookProofreadResponse = {
    jobId, started: true, skippedFresh: 0, plannedChapters: 3, estimatedChunks: 6, estimatedSeconds: 240,
  };
  return created === undefined ? resp : { ...resp, created };
}

describe('BookProofreadStatusRowComponent: the note after a spelling-mode change', () => {
  let h: Harness;
  let landed: Subject<string>;

  beforeEach(async () => {
    landed = new Subject<string>();
    const registry = new FakeRegistry();
    const statusCalls: Harness['statusCalls'] = [];
    const startCalls: Harness['startCalls'] = [];
    await TestBed.configureTestingModule({
      imports: [BookProofreadStatusRowComponent],
      providers: [
        { provide: HebrewStyleService, useValue: { watch: () => NEVER, readState: () => NEVER, setMode: () => NEVER, retryRead: () => undefined, landed$: landed.asObservable() } },
        { provide: AiTierService, useValue: { reread: () => NEVER } },
        { provide: BookProofreadService, useValue: proofreadServiceFake({ statusCalls, startCalls }) },
        { provide: JobRegistryService, useValue: registry },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(BookProofreadStatusRowComponent);
    h = { fixture, component: fixture.componentInstance, registry, statusCalls, startCalls };
  });

  function init(lang: 'he' | 'en' = 'he', bookId = 'book-1'): void {
    const previous = h.component.bookId;
    h.component.bookId = bookId;
    h.component.bookLanguage = lang;
    h.component.chapterCount = 3;
    h.component.chaptersWithText = 3;
    h.component.ngOnChanges({
      bookId: new SimpleChange(previous, bookId, previous === null),
      bookLanguage: new SimpleChange(null, lang, true),
    });
    h.fixture.detectChanges();
  }

  function answerStatus(status: BookProofreadStatusDto): void {
    h.statusCalls[h.statusCalls.length - 1].next(status);
    h.fixture.detectChanges();
  }

  function el(testId: string): HTMLElement | null {
    return h.fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);
  }

  function all(testId: string): NodeListOf<HTMLElement> {
    return h.fixture.nativeElement.querySelectorAll(`[data-testid="${testId}"]`);
  }

  function land(bookId = 'book-1'): void {
    landed.next(bookId);
    h.fixture.detectChanges();
  }

  /** The note, the forced run beside it, and no "nothing to do". */
  function expectNoteWithForcedRun(): void {
    expect(el('bpr-mode-changed')?.textContent?.trim()).toBe(PROOFREAD_STRINGS_HE.modeChangedNote);
    expect(all('bpr-run-again').length).toBe(1);
    expect(el('bpr-run-again')!.textContent!.trim()).toBe(PROOFREAD_STRINGS_HE.runAgainButton);
    expect(el('bpr-nothing-to-do')).toBeNull();
  }

  /** Confirm the consent the latest click opened, answered with `status`, and start `jobId`. */
  function confirmAndStart(status: BookProofreadStatusDto, jobId: string, created?: boolean): void {
    answerStatus(status);
    el('bpr-consent-confirm')!.click();
    h.fixture.detectChanges();
    h.startCalls[h.startCalls.length - 1].reply.next(startResponse(jobId, created));
    h.fixture.detectChanges();
  }

  function endRun(jobId: string, status: TrackedJob['status'], done: number): void {
    h.registry.set(makeJob({ id: jobId, status, completedChunks: done, totalChunks: 3 }));
    h.fixture.detectChanges();
  }

  describe('state matrix', () => {
    it('all fresh: the note replaces "nothing to do" and the forced run stays the only action', () => {
      init();
      answerStatus(makeStatus(ALL_FRESH));
      expect(el('bpr-nothing-to-do')).not.toBeNull();
      expect(el('bpr-mode-changed')).toBeNull();

      land();

      expectNoteWithForcedRun();
      expect(el('bpr-start')).toBeNull();
    });

    it('not all fresh: the forced run renders beside Start, and opens the forced consent', () => {
      init();
      answerStatus(makeStatus(NOT_ALL_FRESH));
      expect(el('bpr-run-again')).toBeNull();

      land();

      expectNoteWithForcedRun();
      expect(el('bpr-start')).not.toBeNull();

      el('bpr-run-again')!.click();
      h.fixture.detectChanges();
      answerStatus(makeStatus(NOT_ALL_FRESH));
      expect(h.component.consent?.force).toBeTrue();
      expect(el('bpr-consent-rerun')!.textContent!.trim()).toBe(PROOFREAD_STRINGS_HE.consentRerunDue);
    });

    it('all fresh: the forced consent still says every chapter is already proofread', () => {
      init();
      answerStatus(makeStatus(ALL_FRESH));
      land();

      el('bpr-run-again')!.click();
      h.fixture.detectChanges();
      answerStatus(makeStatus(ALL_FRESH));
      expect(el('bpr-consent-rerun')!.textContent!.trim()).toBe(PROOFREAD_STRINGS_HE.consentRerun);
    });

    it('running: hidden while the run runs; a normal run ending done leaves the note, since it skipped fresh chapters', () => {
      init();
      answerStatus(makeStatus({ ...NOT_ALL_FRESH, activeJobId: 'RUN1' }));
      expect(h.component.running).toBeTrue();

      land();
      expect(el('bpr-mode-changed')).toBeNull();
      expect(h.component.modeChanged).toBeTrue();

      endRun('RUN1', 'succeeded', 3);
      answerStatus(makeStatus(ALL_FRESH));
      expect(el('bpr-outcome-done')).not.toBeNull();
      expectNoteWithForcedRun();
    });

    it('starting: hidden while the start POST is in flight, back when it fails', () => {
      init();
      answerStatus(makeStatus(NOT_ALL_FRESH));
      land();
      el('bpr-start')!.click();
      h.fixture.detectChanges();
      answerStatus(makeStatus(NOT_ALL_FRESH));
      el('bpr-consent-confirm')!.click();
      h.fixture.detectChanges();
      expect(h.component.starting).toBeTrue();
      expect(el('bpr-mode-changed')).toBeNull();

      h.startCalls[0].reply.error(new Error('boom'));
      h.fixture.detectChanges();
      expectNoteWithForcedRun();
    });

    it('consent open: the note stays beside the consent and the forced run stays enabled', () => {
      init();
      answerStatus(makeStatus(NOT_ALL_FRESH));
      land();
      el('bpr-start')!.click();
      h.fixture.detectChanges();
      answerStatus(makeStatus(NOT_ALL_FRESH));

      expect(el('bpr-consent')).not.toBeNull();
      expectNoteWithForcedRun();
      expect((el('bpr-run-again') as HTMLButtonElement).disabled).toBeFalse();
    });

    it('failed chapters: the note shows beside the failed block, with the forced run', () => {
      init();
      answerStatus(makeStatus({ ...ALL_FRESH, failedChapters: [{ chapterId: 'c2', title: 'Two', order: 1 }] }));
      land();

      expect(el('bpr-failed')).not.toBeNull();
      expectNoteWithForcedRun();
    });

    it('outcome shown: a save landing after a run ended shows the note under the outcome', () => {
      init();
      answerStatus(makeStatus({ ...NOT_ALL_FRESH, activeJobId: 'RUN1' }));
      endRun('RUN1', 'succeeded', 3);
      answerStatus(makeStatus(ALL_FRESH));
      expect(el('bpr-outcome-done')).not.toBeNull();

      land();

      expect(el('bpr-outcome-done')).not.toBeNull();
      expectNoteWithForcedRun();
    });

    it('no coverage: nothing follows a previous mode, so no note and no forced run', () => {
      init();
      answerStatus(makeStatus());
      land();

      expect(el('bpr-mode-changed')).toBeNull();
      expect(el('bpr-run-again')).toBeNull();
      expect(el('bpr-start')).not.toBeNull();
      expect(el('bpr-idle-hint')).not.toBeNull();
    });
  });

  describe('what sets the note', () => {
    it('a save landing before the status answers shows once the status names coverage', () => {
      init();
      land();
      answerStatus(makeStatus(ALL_FRESH));
      expectNoteWithForcedRun();
    });

    it('a save for another book changes nothing', () => {
      init();
      answerStatus(makeStatus(ALL_FRESH));
      land('book-2');
      expect(el('bpr-mode-changed')).toBeNull();
      expect(el('bpr-nothing-to-do')).not.toBeNull();
    });

    it('an English book never shows it: the spelling mode acts on Hebrew proofreads only', () => {
      init('en');
      answerStatus(makeStatus(ALL_FRESH));
      land();
      expect(el('bpr-mode-changed')).toBeNull();
      expect(h.fixture.nativeElement.textContent).not.toContain(PROOFREAD_STRINGS_EN.modeChangedNote);
      expect(el('bpr-nothing-to-do')).not.toBeNull();
    });
  });

  describe('what clears the note', () => {
    it('a forced start answered created: true clears it when that run ends done with no later save', () => {
      init();
      answerStatus(makeStatus(ALL_FRESH));
      land();
      expectNoteWithForcedRun();
      el('bpr-run-again')!.click();
      h.fixture.detectChanges();
      confirmAndStart(makeStatus(ALL_FRESH), 'FORCED1', true);
      expect(h.startCalls[0].force).toBeTrue();
      expect(el('bpr-mode-changed')).toBeNull();

      endRun('FORCED1', 'succeeded', 3);
      answerStatus(makeStatus(ALL_FRESH));

      expect(h.component.modeChanged).toBeFalse();
      expect(el('bpr-mode-changed')).toBeNull();
    });

    for (const [status, done] of [['succeeded', 2], ['canceled', 1], ['failed', 0]] as const) {
      it(`a forced run that ends ${status} with ${done} of 3 chapters keeps it`, () => {
        init();
        answerStatus(makeStatus(ALL_FRESH));
        land();
        el('bpr-run-again')!.click();
        h.fixture.detectChanges();
        confirmAndStart(makeStatus(ALL_FRESH), 'FORCED1', true);

        endRun('FORCED1', status, done);
        answerStatus(makeStatus(ALL_FRESH));

        expectNoteWithForcedRun();
      });
    }

    it('a save landing after the forced start was asked for keeps it when the run ends done', () => {
      init();
      answerStatus(makeStatus(ALL_FRESH));
      land();
      el('bpr-run-again')!.click();
      h.fixture.detectChanges();
      answerStatus(makeStatus(ALL_FRESH));
      el('bpr-consent-confirm')!.click();
      h.fixture.detectChanges();

      land();
      h.startCalls[0].reply.next(startResponse('FORCED1', true));
      h.fixture.detectChanges();
      endRun('FORCED1', 'succeeded', 3);
      answerStatus(makeStatus(ALL_FRESH));

      expectNoteWithForcedRun();
    });

    it('a forced start answered created: false for a run this tab tracks keeps it when that run ends done', () => {
      init();
      answerStatus(makeStatus(ALL_FRESH));
      land();
      h.registry.set(makeJob({ id: 'OTHER', status: 'running' }));
      el('bpr-run-again')!.click();
      h.fixture.detectChanges();
      confirmAndStart(makeStatus(ALL_FRESH), 'OTHER', false);

      endRun('OTHER', 'succeeded', 3);
      answerStatus(makeStatus(ALL_FRESH));

      expectNoteWithForcedRun();
    });

    it('a forced start answered created: false for a run only another tab knew keeps it when that run ends done', () => {
      init();
      answerStatus(makeStatus(NOT_ALL_FRESH));
      land();
      el('bpr-run-again')!.click();
      h.fixture.detectChanges();
      confirmAndStart(makeStatus(NOT_ALL_FRESH), 'OTHER_TAB', false);
      expect(h.startCalls[0].force).toBeTrue();
      expect(h.component.running).toBeTrue();

      endRun('OTHER_TAB', 'succeeded', 3);
      answerStatus(makeStatus(ALL_FRESH));

      expect(el('bpr-outcome-done')).not.toBeNull();
      expect(h.component.modeChanged).toBeTrue();
      expectNoteWithForcedRun();
    });

    it('a forced start answered with no created field keeps it when the run ends done', () => {
      init();
      answerStatus(makeStatus(ALL_FRESH));
      land();
      el('bpr-run-again')!.click();
      h.fixture.detectChanges();
      confirmAndStart(makeStatus(ALL_FRESH), 'FORCED1');
      expect(h.component.running).toBeTrue();

      endRun('FORCED1', 'succeeded', 3);
      answerStatus(makeStatus(ALL_FRESH));

      expect(el('bpr-outcome-done')).not.toBeNull();
      expect(h.component.modeChanged).toBeTrue();
      expectNoteWithForcedRun();
    });

    it('a book change clears it; the new book shows none until a save lands for it', () => {
      init();
      answerStatus(makeStatus(ALL_FRESH));
      land();
      expect(el('bpr-mode-changed')).not.toBeNull();

      init('he', 'book-2');
      answerStatus(makeStatus(ALL_FRESH));
      expect(el('bpr-mode-changed')).toBeNull();
      expect(el('bpr-nothing-to-do')).not.toBeNull();

      land('book-1');
      expect(el('bpr-mode-changed')).toBeNull();
      land('book-2');
      expectNoteWithForcedRun();
    });

    it('destroy stops listening, and a later save throws nothing', () => {
      init();
      answerStatus(makeStatus(ALL_FRESH));
      expect(landed.observed).toBeTrue();

      h.fixture.destroy();

      expect(landed.observed).toBeFalse();
      expect(() => landed.next('book-1')).not.toThrow();
    });
  });
});

/** The real spelling-mode control on the row, over the real style service; the HTTP calls are held open. */
describe('BookProofreadStatusRowComponent: a save through its own spelling-mode control', () => {
  let fixture: ComponentFixture<BookProofreadStatusRowComponent>;
  let statusCalls: Array<Subject<BookProofreadStatusDto>>;
  let patches: Array<Subject<BookHebrewStyleDto>>;

  function style(mode: HebrewKtivMode): BookHebrewStyleDto {
    return {
      hebrewKtivMode: mode,
      effectiveKtivMode: mode,
      defaultKtivMode: 'academy-male',
      appliesToBook: true,
      ktivModeChangedAt: null,
    };
  }

  beforeEach(async () => {
    statusCalls = [];
    patches = [];
    const books = {
      getHebrewStyle: () => new BehaviorSubject(style('academy-male')).asObservable(),
      patchHebrewStyle: () => {
        const reply = new Subject<BookHebrewStyleDto>();
        patches.push(reply);
        return reply.asObservable();
      },
    };
    await TestBed.configureTestingModule({
      imports: [BookProofreadStatusRowComponent],
      providers: [
        { provide: BookService, useValue: books },
        { provide: AiTierService, useValue: { reread: () => NEVER } },
        { provide: BookProofreadService, useValue: proofreadServiceFake({ statusCalls, startCalls: [] }) },
        { provide: JobRegistryService, useValue: new FakeRegistry() },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(BookProofreadStatusRowComponent);
    const component = fixture.componentInstance;
    component.bookId = 'book-1';
    component.bookLanguage = 'he';
    component.chapterCount = 3;
    component.chaptersWithText = 3;
    component.ngOnChanges({
      bookId: new SimpleChange(null, 'book-1', true),
      bookLanguage: new SimpleChange(null, 'he', true),
    });
    fixture.detectChanges();
    statusCalls[0].next(makeStatus(ALL_FRESH));
    fixture.detectChanges();
  });

  function el(testId: string): HTMLElement | null {
    return fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);
  }

  function flip(): void {
    const box = el('ktiv-mode-checkbox') as HTMLInputElement;
    box.checked = !box.checked;
    box.dispatchEvent(new Event('change'));
    fixture.detectChanges();
  }

  it('shows the note only once the save lands', () => {
    flip();
    expect(patches.length).toBe(1);
    expect(el('bpr-mode-changed')).toBeNull();
    expect(el('bpr-nothing-to-do')).not.toBeNull();

    patches[0].next(style('as-written'));
    patches[0].complete();
    fixture.detectChanges();

    expect(el('bpr-mode-changed')?.textContent?.trim()).toBe(PROOFREAD_STRINGS_HE.modeChangedNote);
    expect(el('bpr-nothing-to-do')).toBeNull();
  });

  it('a failed save shows no note', () => {
    flip();
    patches[0].error(new Error('boom'));
    fixture.detectChanges();

    expect(el('bpr-mode-changed')).toBeNull();
    expect(el('bpr-nothing-to-do')).not.toBeNull();
  });
});
