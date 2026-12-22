/**
 * A whole-book proofread the server refuses (409 `proofreadUnavailable`): the row shows the server's own sentence once,
 * in place of the generic start failure, is left ready to try again, and keeps what earlier runs produced. It asks for
 * the book's tier once, and the answer decides whether the sentence is still true.
 */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SimpleChange } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { NEVER, Observable, of, throwError } from 'rxjs';
import { BookProofreadStatusRowComponent } from './book-proofread-status-row.component';
import { BookProofreadService } from '../../core/services/book-proofread.service';
import { HebrewStyleService } from '../../core/services/hebrew-style.service';
import { JobRegistryService } from '../../core/services/job-registry.service';
import { AiTierService } from '../../core/services/ai-tier.service';
import { BookAiTierDto } from '../../core/models/book';
import { BookProofreadStatusDto } from '../../core/models/book-proofread';
import { PROOFREAD_STRINGS_EN, PROOFREAD_STRINGS_HE } from '../../core/i18n/proofread-strings';

const SENTENCE = { he: 'משפט הסירוב של השרת.', en: 'The refusal sentence of the server.' };

function refusal(sentence: unknown, code = 'proofreadUnavailable', status = 409): HttpErrorResponse {
  return new HttpErrorResponse({ status, error: { error: sentence, code, reason: 'routeNotConfigured' } });
}

function makeStatus(overrides: Partial<BookProofreadStatusDto> = {}): BookProofreadStatusDto {
  return {
    activeJobId: null, chaptersWithText: 3, chaptersWithActiveProofread: 2, chaptersStale: 0,
    lastRunAt: new Date().toISOString(), plannedChapters: 1, estimatedChunks: 1, estimatedSeconds: 30,
    forcePlannedChapters: 3, forceEstimatedChunks: 3, forceEstimatedSeconds: 90, unreliableChapters: [],
    failedChapters: [{ chapterId: 'c-3', title: 'Three', order: 2 }], failedEstimatedChunks: 1, failedEstimatedSeconds: 30,
    ...overrides,
  };
}

describe('BookProofreadStatusRowComponent: a refused start', () => {
  let fixture: ComponentFixture<BookProofreadStatusRowComponent>;
  let component: BookProofreadStatusRowComponent;
  let reply: Observable<never>;
  let calls: string[];

  beforeEach(async () => {
    calls = [];
    const start = (name: string) => () => { calls.push(name); return reply; };
    await TestBed.configureTestingModule({
      imports: [BookProofreadStatusRowComponent, HttpClientTestingModule],
      providers: [
        { provide: HebrewStyleService, useValue: { watch: () => NEVER, readState: () => NEVER, setMode: () => NEVER, retryRead: () => undefined, landed$: NEVER } },
        { provide: BookProofreadService, useValue: {
          getStatus: () => of(makeStatus()), start: start('start'), startFailed: start('startFailed'), cancel: () => NEVER,
        } },
        { provide: JobRegistryService, useValue: { track: () => undefined, jobById$: () => of(null) } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(BookProofreadStatusRowComponent);
    component = fixture.componentInstance;
  });

  function init(lang: 'he' | 'en'): void {
    component.bookId = 'book-1';
    component.bookLanguage = lang;
    component.chapterCount = 3;
    component.chaptersWithText = 3;
    component.ngOnChanges({ bookId: new SimpleChange(null, 'book-1', true) });
    fixture.detectChanges();
  }

  const reads = () => TestBed.inject(HttpTestingController).match((r) => r.url.endsWith('/ai-tier'));
  const el = (id: string) => (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(`[data-testid="${id}"]`);

  function press(id: string): void {
    el(id)!.click();
    fixture.detectChanges();
  }

  for (const lang of ['he', 'en'] as const) {
    const S = lang === 'he' ? PROOFREAD_STRINGS_HE : PROOFREAD_STRINGS_EN;
    for (const [button, call] of [['bpr-start', 'start'], ['bpr-retry-failed', 'startFailed']] as const) {
      it(`(${lang}) ${call}: the server's sentence, once, and an idle row that keeps its results`, () => {
        reply = throwError(() => refusal(SENTENCE[lang]));
        init(lang);
        press(button);
        press('bpr-consent-confirm');

        expect(calls).toEqual([call]);
        expect(el('bpr-error')!.textContent!.trim()).toBe(SENTENCE[lang]);
        expect(el('bpr-error')!.getAttribute('role')).toBe('alert');
        const all = fixture.nativeElement.textContent as string;
        expect(all.split(SENTENCE[lang]).length - 1).withContext('said once').toBe(1);
        expect(all).not.toContain(S.startFailed);
        for (const id of ['bpr-starting', 'bpr-running', 'bpr-consent']) expect(el(id)).withContext(id).toBeNull();
        expect(el('bpr-coverage')).not.toBeNull();
        expect(el('bpr-failed-list')).not.toBeNull();
        expect((el(button) as HTMLButtonElement).disabled).toBeFalse();
        expect(component.ktivLockReason).toBeNull();
      });
    }
  }

  it('the next attempt clears the sentence', () => {
    reply = throwError(() => refusal(SENTENCE.en));
    init('en');
    press('bpr-start');
    press('bpr-consent-confirm');
    press('bpr-start');
    expect(el('bpr-error')).toBeNull();
    expect(component.startRefusal).toBeNull();
  });

  it('keeps the last run\'s outcome and download, but not a "failed, run it again"', () => {
    reply = throwError(() => refusal(SENTENCE.en));
    init('en');
    component.outcome = { kind: 'partial', done: 2, total: 3 };
    press('bpr-start');
    press('bpr-consent-confirm');
    expect(el('bpr-outcome-partial')).not.toBeNull();
    expect(el('bpr-download')).not.toBeNull();

    component.outcome = { kind: 'failed', done: 0, total: 3 };
    press('bpr-start');
    press('bpr-consent-confirm');
    expect(el('bpr-outcome-failed')).toBeNull();
    expect(el('bpr-error')!.textContent!.trim()).toBe(SENTENCE.en);
  });

  it('any other failure keeps the generic text: another code, another status, a blank sentence', () => {
    for (const err of [refusal('raw', 'other'), refusal('raw', 'proofreadUnavailable', 500), refusal('  '), new HttpErrorResponse({ status: 0 })]) {
      reply = throwError(() => err);
      init('en');
      press('bpr-start');
      press('bpr-consent-confirm');
      expect(el('bpr-error')!.textContent!.trim()).toBe(PROOFREAD_STRINGS_EN.startFailed);
    }
    expect(reads().length).withContext('only a refusal re-reads the tier').toBe(0);
  });

  describe('the tier re-read', () => {
    const answer = (thinkingReadiness: string): BookAiTierDto => ({
      bookId: 'book-1', tier: 'fast', thinkingReadiness: 'ready', fallbackActive: false, consentRequired: false,
      tasks: [{
        task: 'Proofread', storedTier: null, effectiveTier: 'thinking', thinkingReadiness, fallbackActive: false, tierFixed: true,
      }],
    } as BookAiTierDto);

    function refuse(): void {
      reply = throwError(() => refusal(SENTENCE.en));
      press('bpr-start');
      press('bpr-consent-confirm');
    }
    const error = () => el('bpr-error')?.textContent?.trim() ?? null;

    beforeEach(() => init('en'));

    it('still not set up: one read, the sentence stays once, Start stays, and every tier control hears the answer', () => {
      const heard: BookAiTierDto[] = [];
      const other = TestBed.inject(AiTierService).watch('book-1').subscribe((a) => heard.push(a));
      refuse();
      const [read, ...more] = reads();
      expect(more).toEqual([]);
      const dto = answer('routeNotConfigured');
      read.flush(dto);
      fixture.detectChanges();
      expect(heard).toEqual([dto]);
      expect(error()).toBe(SENTENCE.en);
      expect((el('bpr-start') as HTMLButtonElement).disabled).toBeFalse();
      expect(reads().length).withContext('no chain').toBe(0);
      expect(calls).withContext('no run of its own').toEqual(['start']);
      other.unsubscribe();
    });

    it('ready again: the sentence gives way to "could not be started, try again", and nothing starts', () => {
      refuse();
      reads()[0].flush(answer('ready'));
      fixture.detectChanges();
      expect(error()).toBe(PROOFREAD_STRINGS_EN.startFailed);
      expect(calls).toEqual(['start']);
    });

    it('a failed read keeps the sentence and is not repeated', () => {
      refuse();
      reads()[0].flush('x', { status: 500, statusText: 'err' });
      fixture.detectChanges();
      expect(error()).toBe(SENTENCE.en);
      expect(reads().length).toBe(0);
    });

    it('a second refusal replaces the open read with one of its own', () => {
      refuse();
      const [first] = reads();
      refuse();
      expect(first.cancelled).toBeTrue();
      expect(reads().length).toBe(1);
    });

    it('an answer that comes after the next attempt began writes nothing', () => {
      refuse();
      const [read] = reads();
      press('bpr-start');
      read.flush(answer('ready'));
      fixture.detectChanges();
      expect(error()).toBeNull();
    });

    for (const [name, change] of [
      ['a book switch', () => { component.bookId = 'book-2'; component.ngOnChanges({ bookId: new SimpleChange('book-1', 'book-2', false) }); }],
      ['a language switch', () => { component.bookLanguage = 'he'; component.ngOnChanges({ bookLanguage: new SimpleChange('en', 'he', false) }); }],
      ['leaving the page', () => fixture.destroy()],
    ] as Array<[string, () => void]>) {
      it(`${name} drops the open read`, () => {
        refuse();
        const [read] = reads();
        change();
        expect(read.cancelled).toBeTrue();
        expect(reads().length).toBe(0);
      });
    }
  });
});
