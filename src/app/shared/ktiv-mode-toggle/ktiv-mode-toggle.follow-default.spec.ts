import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SimpleChange } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { Observable, Subject, Subscription } from 'rxjs';
import { KtivModeToggleComponent } from './ktiv-mode-toggle.component';
import { HebrewStyleService } from '../../core/services/hebrew-style.service';
import { BookService } from '../../core/services/book.service';
import { BookHebrewStyleDto, HebrewKtivMode } from '../../core/models/book';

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

/** Stored as-written against the academy-male default: checking the box chooses the default. */
const PINNED = style({ hebrewKtivMode: 'as-written', effectiveKtivMode: 'as-written' });
/** What the server answers after a null PATCH: nothing stored, the book shows the default. */
const FOLLOWS = style({ ktivModeChangedAt: '2026-12-21T10:00:00Z' });

/** An answer from a server that predates `defaultKtivMode`. */
function older(dto: BookHebrewStyleDto): BookHebrewStyleDto {
  const { defaultKtivMode: _dropped, ...rest } = dto;
  return rest as BookHebrewStyleDto;
}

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

describe('KtivModeToggleComponent with the real HebrewStyleService: choosing the default stores null', () => {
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

  function watcher(bookId = 'book-1'): { seen: (BookHebrewStyleDto | null)[]; sub: Subscription } {
    const seen: (BookHebrewStyleDto | null)[] = [];
    const sub = service.watch(bookId).subscribe(v => seen.push(v));
    subs.push(sub);
    return { seen, sub };
  }

  function mount(bookId = 'book-1'): ComponentFixture<KtivModeToggleComponent> {
    const fixture = TestBed.createComponent(KtivModeToggleComponent);
    const c = fixture.componentInstance;
    c.bookId = bookId;
    c.bookLanguage = 'he';
    c.ngOnChanges({ bookId: new SimpleChange(null, bookId, true), bookLanguage: new SimpleChange(null, 'he', true) });
    fixture.detectChanges();
    return fixture;
  }

  function switchBook(f: ComponentFixture<KtivModeToggleComponent>, from: string, to: string): void {
    f.componentInstance.bookId = to;
    f.componentInstance.ngOnChanges({ bookId: new SimpleChange(from, to, false) });
    f.detectChanges();
  }

  const box = (f: ComponentFixture<KtivModeToggleComponent>) =>
    f.nativeElement.querySelector('[data-testid="ktiv-mode-checkbox"]') as HTMLInputElement;

  function flip(f: ComponentFixture<KtivModeToggleComponent>): void {
    const input = box(f);
    input.checked = !input.checked;
    input.dispatchEvent(new Event('change'));
    f.detectChanges();
  }

  /** A control on book-1 showing PINNED (unchecked); the first GET answered. */
  function shownPinned(): ComponentFixture<KtivModeToggleComponent> {
    const control = mount();
    answer(books.reads[0], PINNED);
    control.detectChanges();
    expect(box(control).checked).toBeFalse();
    return control;
  }

  const last = (seen: (BookHebrewStyleDto | null)[]) => seen[seen.length - 1];

  describe('(1) the book changes', () => {
    it('during the PATCH: the old book\'s answer never repaints the new book, and the new book is not saving', () => {
      const control = shownPinned();
      flip(control);
      expect(books.writes[0].mode).toBeNull();
      expect(control.componentInstance.saving).toBeTrue();

      switchBook(control, 'book-1', 'book-2');
      expect(control.componentInstance.saving).toBeFalse();
      answer(books.reads[1], PINNED);
      control.detectChanges();

      answer(books.writes[0], FOLLOWS);
      control.detectChanges();

      expect(books.writes[0].cancelled).toBeFalse();
      expect(landed).toEqual(['book-1']);
      expect(control.componentInstance.style?.hebrewKtivMode).toBe('as-written');
      expect(box(control).checked).toBeFalse();
      expect(box(control).disabled).toBeFalse();
      expect(control.componentInstance.saveFailed).toBeFalse();
      control.destroy();
    });

    it('away and back during the PATCH: the starting book is not saving on return and repaints when the PATCH lands', () => {
      const control = shownPinned();
      flip(control);
      switchBook(control, 'book-1', 'book-2');
      switchBook(control, 'book-2', 'book-1');

      expect(books.reads.filter(r => r.bookId === 'book-1').length).toBe(1);
      expect(control.componentInstance.saving).toBeFalse();
      expect(box(control).checked).toBeFalse();
      expect(box(control).getAttribute('aria-busy')).toBe('false');

      answer(books.writes[0], FOLLOWS);
      control.detectChanges();

      expect(box(control).checked).toBeTrue();
      expect(control.componentInstance.saving).toBeFalse();
      expect(control.componentInstance.style?.hebrewKtivMode).toBeNull();
      control.destroy();
    });

    it('after the PATCH: the new book shows only its own read', () => {
      const control = shownPinned();
      flip(control);
      answer(books.writes[0], FOLLOWS);
      control.detectChanges();
      expect(box(control).checked).toBeTrue();

      switchBook(control, 'book-1', 'book-2');
      expect(control.componentInstance.style).toBeNull();
      answer(books.reads[1], PINNED);
      control.detectChanges();

      expect(books.reads[1].bookId).toBe('book-2');
      expect(box(control).checked).toBeFalse();
      expect(landed).toEqual(['book-1']);
      control.destroy();
    });
  });

  it('(2) destroyed and remounted with the null PATCH pending: the remount shows the last answer, not busy, then repaints to the default', () => {
    const first = shownPinned();
    flip(first);
    first.destroy();

    const again = mount();
    expect(books.reads.length).toBe(1);
    expect(books.writes[0].cancelled).toBeFalse();
    expect(box(again).checked).toBeFalse();
    expect(box(again).disabled).toBeFalse();
    expect(again.componentInstance.saving).toBeFalse();

    answer(books.writes[0], FOLLOWS);
    again.detectChanges();

    expect(box(again).checked).toBeTrue();
    expect(again.componentInstance.style?.hebrewKtivMode).toBeNull();
    expect(again.componentInstance.saveFailed).toBeFalse();
    expect(landed).toEqual(['book-1']);
    again.destroy();
  });

  describe('(3) a GET issued before the null PATCH', () => {
    /** Two writes from elsewhere overlap, so once both settle the book is read again; the control flips while that read is open. */
    function readOpenWhenFlipped(): ComponentFixture<KtivModeToggleComponent> {
      const control = shownPinned();
      subs.push(service.setMode('book-1', 'as-written').subscribe());
      subs.push(service.setMode('book-1', 'as-written').subscribe());
      answer(books.writes[0], PINNED);
      answer(books.writes[1], PINNED);
      control.detectChanges();
      expect(books.reads.length).toBe(2);
      expect(control.componentInstance.saving).toBeFalse();
      flip(control);
      expect(books.writes[2].mode).toBeNull();
      return control;
    }

    it('answering after it is dropped: the box keeps the written default', () => {
      const control = readOpenWhenFlipped();

      answer(books.writes[2], FOLLOWS);
      control.detectChanges();
      expect(box(control).checked).toBeTrue();

      answer(books.reads[1], PINNED);
      control.detectChanges();

      expect(box(control).checked).toBeTrue();
      expect(control.componentInstance.style?.hebrewKtivMode).toBeNull();
      expect(books.reads.length).toBe(2);
      control.destroy();
    });

    it('answering before it is shown, then the PATCH answer replaces it', () => {
      const control = readOpenWhenFlipped();

      answer(books.reads[1], PINNED);
      control.detectChanges();
      expect(control.componentInstance.style?.hebrewKtivMode).toBe('as-written');

      answer(books.writes[2], FOLLOWS);
      control.detectChanges();

      expect(box(control).checked).toBeTrue();
      expect(control.componentInstance.style?.hebrewKtivMode).toBeNull();
      expect(control.componentInstance.saving).toBeFalse();
      expect(books.reads.length).toBe(2);
      control.destroy();
    });
  });

  it('(4) the null PATCH fails with 409: saving lowered, the error shown, the box back on the effective mode, nothing stored changes', () => {
    const other = watcher();
    const control = shownPinned();
    const before = other.seen.length;
    flip(control);
    expect(box(control).checked).toBeTrue();

    books.writes[0].reply.error(new HttpErrorResponse({ status: 409, error: { error: 'concurrentUpdate' } }));
    control.detectChanges();

    const c = control.componentInstance;
    expect(c.saving).toBeFalse();
    expect(c.saveFailed).toBeTrue();
    expect(box(control).checked).toBeFalse();
    expect(box(control).disabled).toBeFalse();
    expect(c.style?.hebrewKtivMode).toBe('as-written');
    expect(other.seen.length).toBe(before);
    expect(landed).toEqual([]);
    control.destroy();
  });

  it('(5) a second control flips during the wait: both PATCH null, the newest answer wins, each control lowers its own busy state', () => {
    const a = shownPinned();
    const b = mount();
    expect(books.reads.length).toBe(1);
    expect(box(b).checked).toBeFalse();

    flip(a);
    flip(b);
    expect(books.writes.map(w => w.mode)).toEqual([null, null]);
    expect(b.componentInstance.saving).toBeTrue();

    answer(books.writes[1], FOLLOWS);
    a.detectChanges();
    b.detectChanges();
    expect(b.componentInstance.saving).toBeFalse();
    expect(a.componentInstance.saving).toBeTrue();
    expect(box(a).checked).toBeTrue();

    answer(books.writes[0], style({ ktivModeChangedAt: '2026-12-21T09:00:00Z' }));
    a.detectChanges();
    b.detectChanges();
    expect(a.componentInstance.saving).toBeFalse();
    expect(a.componentInstance.style?.ktivModeChangedAt).toBe(FOLLOWS.ktivModeChangedAt);
    expect(b.componentInstance.style?.ktivModeChangedAt).toBe(FOLLOWS.ktivModeChangedAt);
    expect(landed).toEqual(['book-1', 'book-1']);

    expect(books.reads.length).toBe(2);
    answer(books.reads[1], FOLLOWS);
    a.detectChanges();
    b.detectChanges();
    expect(box(a).checked).toBeTrue();
    expect(box(b).checked).toBeTrue();
    a.destroy();
    b.destroy();
  });

  it('(6) success with null: nothing stored, the effective mode is the default, the box shows it, the hosts hear it once', () => {
    const other = watcher();
    const control = shownPinned();
    flip(control);

    expect(books.writes.length).toBe(1);
    expect(books.writes[0].mode).toBeNull();
    answer(books.writes[0], FOLLOWS);
    control.detectChanges();

    const shown = control.componentInstance.style!;
    expect(shown.hebrewKtivMode).toBeNull();
    expect(shown.effectiveKtivMode).toBe(shown.defaultKtivMode);
    expect(box(control).checked).toBeTrue();
    expect(box(control).disabled).toBeFalse();
    expect(box(control).getAttribute('aria-busy')).toBe('false');
    expect(last(other.seen)?.hebrewKtivMode).toBeNull();
    expect(landed).toEqual(['book-1']);
    control.destroy();
  });

  it('(7) an older server with no default mode: every flip stores the chosen mode, never null', () => {
    const control = mount();
    answer(books.reads[0], older(PINNED));
    control.detectChanges();
    expect(control.componentInstance.style?.defaultKtivMode).toBe('as-written');

    flip(control);
    answer(books.writes[0], older(style({ hebrewKtivMode: 'academy-male' })));
    control.detectChanges();
    expect(box(control).checked).toBeTrue();
    flip(control);

    expect(books.writes.map(w => w.mode)).toEqual(['academy-male', 'as-written']);
    control.destroy();
  });

  describe('(8) teardown', () => {
    it('with the null PATCH pending throws nothing; the write is not cancelled and lands for the other watcher', () => {
      const other = watcher();
      const control = shownPinned();
      flip(control);
      const c = control.componentInstance;
      const markForCheck = spyOn((c as any).cdr, 'markForCheck');

      expect(() => control.destroy()).not.toThrow();
      expect(books.writes[0].cancelled).toBeFalse();
      expect(() => answer(books.writes[0], FOLLOWS)).not.toThrow();

      expect(last(other.seen)?.hebrewKtivMode).toBeNull();
      expect(landed).toEqual(['book-1']);
      expect(markForCheck).not.toHaveBeenCalled();
    });

    it('with nothing pending leaves no entry, so the next visit reads again', () => {
      const control = shownPinned();
      control.destroy();

      watcher();
      expect(books.reads.length).toBe(2);
    });
  });
});
