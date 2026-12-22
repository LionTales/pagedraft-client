/**
 * A whole-book proofread the server refuses (409 `proofreadUnavailable`): the row shows the server's own sentence once,
 * in place of the generic start failure, is left ready to try again, and keeps what earlier runs produced.
 */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SimpleChange } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { NEVER, Observable, of, throwError } from 'rxjs';
import { BookProofreadStatusRowComponent } from './book-proofread-status-row.component';
import { BookProofreadService } from '../../core/services/book-proofread.service';
import { HebrewStyleService } from '../../core/services/hebrew-style.service';
import { JobRegistryService } from '../../core/services/job-registry.service';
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
      imports: [BookProofreadStatusRowComponent],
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
  });
});
