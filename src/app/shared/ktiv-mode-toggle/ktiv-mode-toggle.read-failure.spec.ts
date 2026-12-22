import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SimpleChange } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { Observable, Subject, Subscription } from 'rxjs';
import { KtivModeToggleComponent } from './ktiv-mode-toggle.component';
import { HebrewStyleService } from '../../core/services/hebrew-style.service';
import { BookService } from '../../core/services/book.service';
import { BookHebrewStyleDto, HebrewKtivMode } from '../../core/models/book';
import { RUN_STRINGS_HE } from '../../core/i18n/run-strings';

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

const AS_WRITTEN = style({ hebrewKtivMode: 'as-written', effectiveKtivMode: 'as-written', ktivModeChangedAt: '2026-12-21T10:00:00Z' });

interface HeldRequest {
  bookId: string;
  mode?: HebrewKtivMode | null;
  reply: Subject<BookHebrewStyleDto>;
  /** Torn down before it settled: the HTTP request would have been aborted. */
  cancelled: boolean;
}

/** Every GET and PATCH is a held-open Subject the spec answers; a teardown before it settles counts as a cancel. */
class HeldBookService {
  readonly reads: HeldRequest[] = [];
  readonly writes: HeldRequest[] = [];

  getHebrewStyle(bookId: string): Observable<BookHebrewStyleDto> {
    return this.held(this.reads, { bookId, reply: new Subject(), cancelled: false });
  }

  patchHebrewStyle(bookId: string, mode: HebrewKtivMode | null): Observable<BookHebrewStyleDto> {
    return this.held(this.writes, { bookId, mode, reply: new Subject(), cancelled: false });
  }

  private held(list: HeldRequest[], entry: HeldRequest): Observable<BookHebrewStyleDto> {
    list.push(entry);
    return new Observable<BookHebrewStyleDto>(sub => {
      let settled = false;
      const inner = entry.reply.subscribe({
        next: v => sub.next(v),
        error: e => { settled = true; sub.error(e); },
        complete: () => { settled = true; sub.complete(); },
      });
      return () => {
        if (!settled) entry.cancelled = true;
        inner.unsubscribe();
      };
    });
  }
}

function answer(request: HeldRequest, dto: BookHebrewStyleDto): void {
  request.reply.next(dto);
  request.reply.complete();
}

function fail(request: HeldRequest): void {
  request.reply.error(new HttpErrorResponse({ status: 500, statusText: 'Server Error' }));
}

describe('KtivModeToggleComponent with the real HebrewStyleService: a failed read shows a retry', () => {
  let books: HeldBookService;
  let service: HebrewStyleService;
  let landed: string[];
  let subs: Subscription[];

  beforeEach(async () => {
    books = new HeldBookService();
    await TestBed.configureTestingModule({
      imports: [KtivModeToggleComponent],
      providers: [{ provide: BookService, useValue: books }],
    }).compileComponents();
    service = TestBed.inject(HebrewStyleService);
    landed = [];
    subs = [service.landed$.subscribe(id => landed.push(id))];
  });

  afterEach(() => subs.forEach(s => s.unsubscribe()));

  function mount(bookId = 'book-1', lang = 'he'): ComponentFixture<KtivModeToggleComponent> {
    const fixture = TestBed.createComponent(KtivModeToggleComponent);
    const c = fixture.componentInstance;
    c.bookId = bookId;
    c.bookLanguage = lang;
    c.ngOnChanges({ bookId: new SimpleChange(null, bookId, true), bookLanguage: new SimpleChange(null, lang, true) });
    fixture.detectChanges();
    return fixture;
  }

  function switchBook(f: ComponentFixture<KtivModeToggleComponent>, from: string, to: string): void {
    f.componentInstance.bookId = to;
    f.componentInstance.ngOnChanges({ bookId: new SimpleChange(from, to, false) });
    f.detectChanges();
  }

  function watcher(bookId = 'book-1'): (BookHebrewStyleDto | null)[] {
    const seen: (BookHebrewStyleDto | null)[] = [];
    subs.push(service.watch(bookId).subscribe(v => seen.push(v)));
    return seen;
  }

  const q = (f: ComponentFixture<KtivModeToggleComponent>, id: string): HTMLElement | null =>
    f.nativeElement.querySelector(`[data-testid="${id}"]`);
  const retry = (f: ComponentFixture<KtivModeToggleComponent>) => q(f, 'ktiv-mode-retry') as HTMLButtonElement;
  const box = (f: ComponentFixture<KtivModeToggleComponent>) => q(f, 'ktiv-mode-checkbox') as HTMLInputElement;

  function click(f: ComponentFixture<KtivModeToggleComponent>): void {
    retry(f).click();
    f.detectChanges();
  }

  /** The failure row with its retry enabled; the box beside it disabled and of unknown state. */
  function expectFailureShown(f: ComponentFixture<KtivModeToggleComponent>, retrying = false): void {
    f.detectChanges();
    expect(q(f, 'ktiv-mode-toggle')).toBeNull();
    const row = q(f, 'ktiv-mode-load-failed')!;
    expect(row).not.toBeNull();
    expect(row.getAttribute('dir')).toBe('rtl');
    const failedBox = q(f, 'ktiv-mode-load-failed-box') as HTMLInputElement;
    expect(failedBox.disabled).toBeTrue();
    expect(failedBox.indeterminate).toBeTrue();
    const error = q(f, 'ktiv-mode-load-error')!;
    expect(error.textContent!.trim()).toBe(RUN_STRINGS_HE.ktivLoadFailed);
    expect(failedBox.getAttribute('aria-describedby')).toBe(error.id);
    expect(retry(f).textContent!.trim()).toBe(RUN_STRINGS_HE.ktivLoadRetry);
    expect(retry(f).disabled).toBe(retrying);
    expect(retry(f).getAttribute('aria-busy')).toBe(String(retrying));
  }

  /** A control on book-1 whose first GET failed. */
  function failedControl(): ComponentFixture<KtivModeToggleComponent> {
    const control = mount();
    expect(books.reads.length).toBe(1);
    fail(books.reads[0]);
    expectFailureShown(control);
    return control;
  }

  it('a non-Hebrew chrome renders nothing and reads nothing', () => {
    const control = mount('book-1', 'en');
    expect(books.reads.length).toBe(0);
    expect(control.nativeElement.textContent.trim()).toBe('');
  });

  it('before the first read answers, nothing renders', () => {
    const control = mount();
    expect(q(control, 'ktiv-mode-load-failed')).toBeNull();
    expect(q(control, 'ktiv-mode-toggle')).toBeNull();
    expect(books.reads[0].cancelled).toBeFalse();
  });

  describe('(1) the read fails, then a retry', () => {
    it('succeeds: the retry stays disabled while it reads, then the box replaces the failure', () => {
      const control = failedControl();

      click(control);
      expect(books.reads.length).toBe(2);
      expectFailureShown(control, true);

      answer(books.reads[1], AS_WRITTEN);
      control.detectChanges();
      expect(q(control, 'ktiv-mode-load-failed')).toBeNull();
      expect(box(control).disabled).toBeFalse();
      expect(box(control).checked).toBeFalse();
      expect(books.reads.length).toBe(2);
    });

    it('fails again: the failure stays with its retry enabled, and a third attempt reads once more', () => {
      const control = failedControl();
      click(control);
      fail(books.reads[1]);
      expectFailureShown(control);

      click(control);
      expect(books.reads.length).toBe(3);
    });
  });

  describe('(2) a retry while another read for the book is in flight', () => {
    it('issues no second read, from the disabled button or from the service', () => {
      const control = failedControl();
      click(control);
      expect(books.reads.length).toBe(2);

      click(control);
      control.componentInstance.retryRead();
      service.retryRead('book-1');
      expect(books.reads.length).toBe(2);

      answer(books.reads[1], style());
      control.detectChanges();
      expect(box(control).checked).toBeTrue();
    });

    it('during the first read, before any failure, a retry reads nothing', () => {
      const control = mount();
      service.retryRead('book-1');
      expect(books.reads.length).toBe(1);
      answer(books.reads[0], style());
      control.detectChanges();
      expect(box(control).checked).toBeTrue();
    });
  });

  describe('(3) the book changes', () => {
    it('while the failure shows: the control follows the new book, and coming back reads book-1 again', () => {
      const control = failedControl();

      switchBook(control, 'book-1', 'book-2');
      expect(q(control, 'ktiv-mode-load-failed')).toBeNull();
      expect(books.reads.length).toBe(2);
      expect(books.reads[1].bookId).toBe('book-2');
      answer(books.reads[1], AS_WRITTEN);
      control.detectChanges();
      expect(box(control).checked).toBeFalse();

      switchBook(control, 'book-2', 'book-1');
      expect(books.reads.length).toBe(3);
      expect(books.reads[2].bookId).toBe('book-1');
      answer(books.reads[2], style());
      control.detectChanges();
      expect(box(control).checked).toBeTrue();
    });

    it('while the failure shows and book-2 also fails: the failure is book-2\'s, and its retry reads book-2', () => {
      const control = failedControl();
      switchBook(control, 'book-1', 'book-2');
      fail(books.reads[1]);
      expectFailureShown(control);

      click(control);
      expect(books.reads.length).toBe(3);
      expect(books.reads[2].bookId).toBe('book-2');
    });

    it('during the retry, as the last watcher: the retry read is cancelled and never reaches book-2', () => {
      const control = failedControl();
      click(control);
      const retryRead = books.reads[1];

      switchBook(control, 'book-1', 'book-2');
      expect(retryRead.cancelled).toBeTrue();
      expect(books.reads[2].bookId).toBe('book-2');
      expect(q(control, 'ktiv-mode-load-failed')).toBeNull();
      expect(control.componentInstance.reading).toBeTrue();

      answer(books.reads[2], AS_WRITTEN);
      control.detectChanges();
      expect(box(control).checked).toBeFalse();
      expect(control.componentInstance.reading).toBeFalse();
    });

    it('during the retry, with another watcher on book-1: the read lands for book-1 only', () => {
      const other = watcher();
      const control = failedControl();
      click(control);
      const retryRead = books.reads[1];

      switchBook(control, 'book-1', 'book-2');
      expect(retryRead.cancelled).toBeFalse();
      answer(retryRead, AS_WRITTEN);
      control.detectChanges();

      expect(other[other.length - 1]?.effectiveKtivMode).toBe('as-written');
      expect(q(control, 'ktiv-mode-toggle')).toBeNull();
      expect(q(control, 'ktiv-mode-load-failed')).toBeNull();
      answer(books.reads[2], style());
      control.detectChanges();
      expect(box(control).checked).toBeTrue();
    });
  });

  describe('(4) a second watcher joins after the failure', () => {
    it('sees the failure with no new read, and one retry from either control makes one read for both', () => {
      const first = failedControl();
      const second = mount();
      expect(books.reads.length).toBe(1);
      expectFailureShown(second);

      click(second);
      expect(books.reads.length).toBe(2);
      expectFailureShown(first, true);
      expectFailureShown(second, true);
      first.componentInstance.retryRead();
      expect(books.reads.length).toBe(2);

      answer(books.reads[1], AS_WRITTEN);
      first.detectChanges();
      second.detectChanges();
      expect(box(first).checked).toBeFalse();
      expect(box(second).checked).toBeFalse();
    });
  });

  describe('(5) a PATCH answer lands while the failure shows', () => {
    it('the answer clears the failure and the box shows it', () => {
      const control = failedControl();
      subs.push(service.setMode('book-1', 'as-written').subscribe());

      answer(books.writes[0], AS_WRITTEN);
      control.detectChanges();

      expect(q(control, 'ktiv-mode-load-failed')).toBeNull();
      expect(box(control).checked).toBeFalse();
      expect(box(control).disabled).toBeFalse();
      expect(landed).toEqual(['book-1']);
      expect(books.reads.length).toBe(1);
    });

    it('a failed PATCH leaves the failure and its retry', () => {
      const control = failedControl();
      subs.push(service.setMode('book-1', 'as-written').subscribe({ error: () => undefined }));
      books.writes[0].reply.error(new HttpErrorResponse({ status: 500 }));
      expectFailureShown(control);
      expect(landed).toEqual([]);
    });
  });

  describe('(6a) the first answer names an unrecognised mode', () => {
    it('shows the failure with its retry, and the answer to the retry replaces it', () => {
      const control = mount();
      answer(books.reads[0], { ...style(), effectiveKtivMode: 'something-else' as HebrewKtivMode });
      expectFailureShown(control);

      click(control);
      expect(books.reads.length).toBe(2);
      answer(books.reads[1], AS_WRITTEN);
      control.detectChanges();
      expect(q(control, 'ktiv-mode-load-failed')).toBeNull();
      expect(box(control).checked).toBeFalse();
    });
  });

  describe('(6b) the read after two overlapping writes fails', () => {
    /** A control showing academy-male from writes that landed newer first; the re-read is held open. */
    function overlapped(): ComponentFixture<KtivModeToggleComponent> {
      const control = mount();
      answer(books.reads[0], style());
      subs.push(service.setMode('book-1', 'as-written').subscribe());
      subs.push(service.setMode('book-1', 'academy-male').subscribe());
      answer(books.writes[1], style({ hebrewKtivMode: 'academy-male' }));
      answer(books.writes[0], AS_WRITTEN);
      control.detectChanges();
      expect(books.reads.length).toBe(2);
      expect(box(control).checked).toBeTrue();
      return control;
    }

    it('shows the failure in place of the provisional box, and a retry shows the stored mode', () => {
      const control = overlapped();
      fail(books.reads[1]);
      expectFailureShown(control);

      click(control);
      expect(books.reads.length).toBe(3);
      expectFailureShown(control, true);
      answer(books.reads[2], AS_WRITTEN);
      control.detectChanges();
      expect(q(control, 'ktiv-mode-load-failed')).toBeNull();
      expect(box(control).checked).toBeFalse();
    });

    it('a second control joining the failure shows it too, and its retry reads once for both', () => {
      const first = overlapped();
      fail(books.reads[1]);
      const second = mount();
      expect(books.reads.length).toBe(2);
      expectFailureShown(second);

      click(second);
      first.componentInstance.retryRead();
      expect(books.reads.length).toBe(3);
      answer(books.reads[2], AS_WRITTEN);
      first.detectChanges();
      second.detectChanges();
      expect(box(first).checked).toBeFalse();
      expect(box(second).checked).toBeFalse();
    });

    it('as the last watcher leaving during it: the re-read is cancelled and a later visit reads again', () => {
      const control = overlapped();
      const reconcile = books.reads[1];
      control.destroy();
      expect(reconcile.cancelled).toBeTrue();

      const again = mount();
      expect(books.reads.length).toBe(3);
      answer(books.reads[2], AS_WRITTEN);
      again.detectChanges();
      expect(box(again).checked).toBeFalse();
    });
  });

  describe('(6) teardown during the retry', () => {
    it('as the last watcher: no throw, the read is cancelled, and a later visit reads again', () => {
      const control = failedControl();
      click(control);
      const retryRead = books.reads[1];

      expect(() => control.destroy()).not.toThrow();
      expect(retryRead.cancelled).toBeTrue();

      const again = mount();
      expect(books.reads.length).toBe(3);
      expect(q(again, 'ktiv-mode-load-failed')).toBeNull();
    });

    it('with another watcher: the read lands for it and the destroyed control is not touched', () => {
      const other = watcher();
      const control = failedControl();
      click(control);
      const c = control.componentInstance;
      const markForCheck = spyOn((c as any).cdr, 'markForCheck');

      control.destroy();
      expect(books.reads[1].cancelled).toBeFalse();
      answer(books.reads[1], AS_WRITTEN);

      expect(other[other.length - 1]?.effectiveKtivMode).toBe('as-written');
      expect(c.style).toBeNull();
      expect(c.reading).toBeTrue();
      expect(markForCheck).not.toHaveBeenCalled();
    });
  });
});
