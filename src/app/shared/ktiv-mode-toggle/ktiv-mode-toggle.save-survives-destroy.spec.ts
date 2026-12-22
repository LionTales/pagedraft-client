import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SimpleChange } from '@angular/core';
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

const AS_WRITTEN = style({ hebrewKtivMode: 'as-written', effectiveKtivMode: 'as-written' });
const ACADEMY = style({ hebrewKtivMode: 'academy-male', effectiveKtivMode: 'academy-male' });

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

describe('KtivModeToggleComponent with the real HebrewStyleService: a save outlives its control', () => {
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

  /** Another mounted surface on the book: what it has been shown, newest last. */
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

  const box = (f: ComponentFixture<KtivModeToggleComponent>) =>
    f.nativeElement.querySelector('[data-testid="ktiv-mode-checkbox"]') as HTMLInputElement;

  function flip(f: ComponentFixture<KtivModeToggleComponent>): void {
    const input = box(f);
    input.checked = !input.checked;
    input.dispatchEvent(new Event('change'));
    f.detectChanges();
  }

  /** A shown control on book-1 with academy-male, beside another watcher of the book. */
  function shownBesideWatcher() {
    const other = watcher();
    answer(books.reads[0], style());
    const control = mount();
    return { other, control };
  }

  const last = (seen: (BookHebrewStyleDto | null)[]) => seen[seen.length - 1]?.effectiveKtivMode;

  it('(1) destroyed with the PATCH open, then success: the write is not cancelled, watchers repaint, hosts hear it, the dead view is untouched', () => {
    const { other, control } = shownBesideWatcher();
    flip(control);
    const c = control.componentInstance;
    const markForCheck = spyOn((c as any).cdr, 'markForCheck');

    control.destroy();
    expect(books.writes[0].cancelled).toBeFalse();

    answer(books.writes[0], AS_WRITTEN);

    expect(last(other.seen)).toBe('as-written');
    expect(landed).toEqual(['book-1']);
    expect(c.saving).toBeTrue();
    expect(c.saveFailed).toBeFalse();
    expect(markForCheck).not.toHaveBeenCalled();
    expect(books.reads.length).toBe(1);
  });

  it('(2) destroyed with the PATCH open, then failure: nothing repaints, no host hears it, and the book holds no leftover entry', () => {
    const { other, control } = shownBesideWatcher();
    flip(control);
    const c = control.componentInstance;
    control.destroy();
    const before = other.seen.length;

    books.writes[0].reply.error(new Error('500'));

    expect(other.seen.length).toBe(before);
    expect(last(other.seen)).toBe('academy-male');
    expect(landed).toEqual([]);
    expect(c.saveFailed).toBeFalse();
    other.sub.unsubscribe();
    watcher();
    expect(books.reads.length).toBe(2);
  });

  it('(3) the book changes mid-save: the old book\'s write lands for its watchers and hosts, the control shows only the new book', () => {
    const { other, control } = shownBesideWatcher();
    flip(control);
    const c = control.componentInstance;
    c.bookId = 'book-2';
    c.ngOnChanges({ bookId: new SimpleChange('book-1', 'book-2', false) });
    control.detectChanges();
    expect(books.writes[0].cancelled).toBeFalse();
    expect(c.saving).toBeFalse();
    answer(books.reads[1], style({ hebrewKtivMode: 'as-written', effectiveKtivMode: 'as-written' }));
    control.detectChanges();

    answer(books.writes[0], ACADEMY);
    control.detectChanges();

    expect(last(other.seen)).toBe('academy-male');
    expect(landed).toEqual(['book-1']);
    expect(c.style?.effectiveKtivMode).toBe('as-written');
    expect(box(control).checked).toBeFalse();
    expect(box(control).disabled).toBeFalse();
    control.destroy();
  });

  it('(3) the book changes mid-save and the old book\'s write fails: the control on the new book shows no error', () => {
    const { control } = shownBesideWatcher();
    flip(control);
    const c = control.componentInstance;
    c.bookId = 'book-2';
    c.ngOnChanges({ bookId: new SimpleChange('book-1', 'book-2', false) });
    answer(books.reads[1], style());
    control.detectChanges();

    books.writes[0].reply.error(new Error('500'));
    control.detectChanges();

    expect(c.saveFailed).toBeFalse();
    expect(control.nativeElement.querySelector('[data-testid="ktiv-mode-save-error"]')).toBeNull();
    control.destroy();
  });

  it('(4) a remount before the PATCH lands shows the last accepted mode, enabled, with no new read, and repaints when the write lands', () => {
    const first = mount();
    answer(books.reads[0], style());
    first.detectChanges();
    flip(first);
    first.destroy();

    const again = mount();
    expect(books.reads.length).toBe(1);
    expect(box(again).checked).toBeTrue();
    expect(box(again).disabled).toBeFalse();
    expect(box(again).getAttribute('aria-busy')).toBe('false');

    answer(books.writes[0], AS_WRITTEN);
    again.detectChanges();

    expect(box(again).checked).toBeFalse();
    expect(again.componentInstance.saveFailed).toBeFalse();
    again.destroy();
  });

  describe('(5) two writes overlapping', () => {
    it('older answers first: each answer repaints in turn, both reach the hosts, and the book is read again once both settle', () => {
      const { seen } = watcher();
      answer(books.reads[0], style());
      subs.push(service.setMode('book-1', 'as-written').subscribe());
      subs.push(service.setMode('book-1', 'academy-male').subscribe());

      answer(books.writes[0], AS_WRITTEN);
      expect(last(seen)).toBe('as-written');
      expect(books.reads.length).toBe(1);
      answer(books.writes[1], ACADEMY);
      expect(last(seen)).toBe('academy-male');
      expect(landed).toEqual(['book-1', 'book-1']);

      expect(books.reads.length).toBe(2);
      answer(books.reads[1], ACADEMY);
      expect(last(seen)).toBe('academy-male');
    });

    it('newer answers first: the older answer cannot repaint, and the read after both settle shows what the server kept', () => {
      const { seen } = watcher();
      answer(books.reads[0], style());
      subs.push(service.setMode('book-1', 'as-written').subscribe());
      subs.push(service.setMode('book-1', 'academy-male').subscribe());

      answer(books.writes[1], ACADEMY);
      answer(books.writes[0], AS_WRITTEN);
      expect(last(seen)).toBe('academy-male');
      expect(landed).toEqual(['book-1', 'book-1']);

      expect(books.reads.length).toBe(2);
      answer(books.reads[1], AS_WRITTEN);
      expect(last(seen)).toBe('as-written');
    });

    it('with no watcher left, the settled overlap reads nothing and the next visit reads again', () => {
      subs.push(service.setMode('book-1', 'as-written').subscribe());
      subs.push(service.setMode('book-1', 'academy-male').subscribe());
      answer(books.writes[0], AS_WRITTEN);
      answer(books.writes[1], ACADEMY);
      expect(books.reads.length).toBe(0);

      watcher();
      expect(books.reads.length).toBe(1);
    });
  });

  it('(6) the last watcher leaves with a write pending: the book\'s entry lives until the write settles, then a visit reads again', () => {
    const only = mount();
    answer(books.reads[0], style());
    only.detectChanges();
    flip(only);
    only.destroy();

    const during = watcher();
    expect(books.reads.length).toBe(1);
    expect(last(during.seen)).toBe('academy-male');
    during.sub.unsubscribe();

    answer(books.writes[0], AS_WRITTEN);
    expect(books.writes[0].cancelled).toBeFalse();
    expect(landed).toEqual(['book-1']);

    watcher();
    expect(books.reads.length).toBe(2);
  });
});
