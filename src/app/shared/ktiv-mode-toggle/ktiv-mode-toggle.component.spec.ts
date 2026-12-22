import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SimpleChange } from '@angular/core';
import { BehaviorSubject, Observable, ReplaySubject, Subject } from 'rxjs';
import { KtivModeLockReason, KtivModeToggleComponent } from './ktiv-mode-toggle.component';
import { HebrewStyleReadState, HebrewStyleService } from '../../core/services/hebrew-style.service';
import { BookHebrewStyleDto, HebrewKtivMode } from '../../core/models/book';
import { RUN_STRINGS_EN, RUN_STRINGS_HE } from '../../core/i18n/run-strings';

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

/** One shared answer per book, and a write that runs to its end whatever its caller does, as the real service. */
class FakeHebrewStyleService {
  readonly answer$ = new BehaviorSubject<BookHebrewStyleDto | null>(null);
  readonly readState$ = new BehaviorSubject<HebrewStyleReadState>({ failed: false, reading: false });
  readonly watched: string[] = [];
  readonly retried: string[] = [];
  readonly writes: { bookId: string; mode: HebrewKtivMode | null; reply: Subject<BookHebrewStyleDto> }[] = [];

  watch(bookId: string): Observable<BookHebrewStyleDto | null> {
    this.watched.push(bookId);
    return this.answer$;
  }

  readState(): Observable<HebrewStyleReadState> {
    return this.readState$;
  }

  retryRead(bookId: string): void {
    this.retried.push(bookId);
  }

  setMode(bookId: string, mode: HebrewKtivMode | null): Observable<BookHebrewStyleDto> {
    const reply = new Subject<BookHebrewStyleDto>();
    this.writes.push({ bookId, mode, reply });
    const outcome = new ReplaySubject<BookHebrewStyleDto>(1);
    reply.subscribe({
      next: v => { this.answer$.next(v); outcome.next(v); outcome.complete(); },
      error: e => outcome.error(e),
    });
    return outcome.asObservable();
  }
}

const EM_DASH = String.fromCharCode(0x2014);

describe('KtivModeToggleComponent', () => {
  let fixture: ComponentFixture<KtivModeToggleComponent>;
  let component: KtivModeToggleComponent;
  let service: FakeHebrewStyleService;

  beforeEach(async () => {
    service = new FakeHebrewStyleService();
    await TestBed.configureTestingModule({
      imports: [KtivModeToggleComponent],
      providers: [{ provide: HebrewStyleService, useValue: service }],
    }).compileComponents();
    fixture = TestBed.createComponent(KtivModeToggleComponent);
    component = fixture.componentInstance;
  });

  function bind(bookId: string | null, bookLanguage: string | null): void {
    component.bookId = bookId;
    component.bookLanguage = bookLanguage;
    component.ngOnChanges({
      bookId: new SimpleChange(null, bookId, true),
      bookLanguage: new SimpleChange(null, bookLanguage, true),
    });
    fixture.detectChanges();
  }

  const q = (id: string): HTMLElement | null =>
    fixture.nativeElement.querySelector(`[data-testid="${id}"]`);
  const box = () => q('ktiv-mode-checkbox') as HTMLInputElement;

  function flip(): void {
    const input = box();
    input.checked = !input.checked;
    input.dispatchEvent(new Event('change'));
    fixture.detectChanges();
  }

  it('renders nothing until the mode is read', () => {
    bind('book-1', 'he');
    expect(q('ktiv-mode-toggle')).toBeNull();
  });

  it('an English book neither reads the mode nor renders the control', () => {
    bind('book-1', 'en');
    service.answer$.next(style({ appliesToBook: false }));
    fixture.detectChanges();
    expect(service.watched).toEqual([]);
    expect(q('ktiv-mode-toggle')).toBeNull();
  });

  it('renders nothing when the server says the mode does not apply to the book', () => {
    bind('book-1', 'he');
    service.answer$.next(style({ appliesToBook: false }));
    fixture.detectChanges();
    expect(q('ktiv-mode-toggle')).toBeNull();
  });

  it('a Hebrew book shows one labelled checkbox, RTL, with the info text wired to it', () => {
    bind('book-1', 'he');
    service.answer$.next(style());
    fixture.detectChanges();

    const row = q('ktiv-mode-toggle')!;
    expect(row.getAttribute('dir')).toBe('rtl');
    expect(row.querySelector('label')!.textContent).toContain(RUN_STRINGS_HE.ktivCheckboxLabel);
    expect(box().closest('label')).not.toBeNull();
    const popover = q('ktiv-mode-info-popover')!;
    expect(popover.textContent!.trim()).toBe(RUN_STRINGS_HE.ktivCheckboxInfo);
    expect(box().getAttribute('aria-describedby')).toBe(popover.id);
    expect(q('ktiv-mode-info')!.getAttribute('aria-label')).toBe(RUN_STRINGS_HE.ktivInfoAria);
  });

  it('checked follows the EFFECTIVE mode, so a book on the app default shows the default', () => {
    bind('book-1', 'he');
    service.answer$.next(style({ hebrewKtivMode: null, effectiveKtivMode: 'academy-male' }));
    fixture.detectChanges();
    expect(box().checked).toBeTrue();

    service.answer$.next(style({ hebrewKtivMode: null, effectiveKtivMode: 'as-written', defaultKtivMode: 'as-written' }));
    fixture.detectChanges();
    expect(box().checked).toBeFalse();
  });

  it('with academy-male the default: unchecking stores as-written, checking again stores null so the book follows the default', () => {
    bind('book-1', 'he');
    service.answer$.next(style());
    fixture.detectChanges();

    flip();
    expect(service.writes.map(w => w.mode)).toEqual(['as-written']);
    service.writes[0].reply.next(style({ hebrewKtivMode: 'as-written', effectiveKtivMode: 'as-written' }));
    fixture.detectChanges();
    expect(box().checked).toBeFalse();

    flip();
    expect(service.writes.map(w => w.mode)).toEqual(['as-written', null]);
    expect(service.writes[1].bookId).toBe('book-1');
  });

  it('with as-written the default: checking stores academy-male, unchecking again stores null', () => {
    const asWrittenDefault = { effectiveKtivMode: 'as-written', defaultKtivMode: 'as-written' } as const;
    bind('book-1', 'he');
    service.answer$.next(style(asWrittenDefault));
    fixture.detectChanges();

    flip();
    expect(service.writes.map(w => w.mode)).toEqual(['academy-male']);
    service.writes[0].reply.next(style({ ...asWrittenDefault, hebrewKtivMode: 'academy-male', effectiveKtivMode: 'academy-male' }));
    fixture.detectChanges();
    expect(box().checked).toBeTrue();

    flip();
    expect(service.writes.map(w => w.mode)).toEqual(['academy-male', null]);
  });

  it('a book pinned to the default\'s own mode stores the other mode explicitly, and null on the way back', () => {
    bind('book-1', 'he');
    service.answer$.next(style({ hebrewKtivMode: 'academy-male' }));
    fixture.detectChanges();

    flip();
    service.writes[0].reply.next(style({ hebrewKtivMode: 'as-written', effectiveKtivMode: 'as-written' }));
    fixture.detectChanges();
    flip();

    expect(service.writes.map(w => w.mode)).toEqual(['as-written', null]);
  });

  it('the checkbox is disabled while the save is in flight and enabled after it', () => {
    bind('book-1', 'he');
    service.answer$.next(style());
    fixture.detectChanges();

    flip();
    expect(box().disabled).toBeTrue();
    expect(box().getAttribute('aria-busy')).toBe('true');

    service.writes[0].reply.next(style({ hebrewKtivMode: 'as-written', effectiveKtivMode: 'as-written' }));
    fixture.detectChanges();
    expect(box().disabled).toBeFalse();
  });

  it('a failed save shows the error and puts the box back to the book\'s mode', () => {
    bind('book-1', 'he');
    service.answer$.next(style());
    fixture.detectChanges();

    flip();
    expect(box().checked).toBeFalse();
    service.writes[0].reply.error(new Error('500'));
    fixture.detectChanges();

    expect(box().checked).toBeTrue();
    expect(box().disabled).toBeFalse();
    const error = q('ktiv-mode-save-error')!;
    expect(error.getAttribute('role')).toBe('alert');
    expect(error.textContent!.trim()).toBe(RUN_STRINGS_HE.ktivSaveFailed);

    flip();
    expect(q('ktiv-mode-save-error')).toBeNull();
  });

  it('a write from another control repaints this one', () => {
    bind('book-1', 'he');
    service.answer$.next(style());
    fixture.detectChanges();
    expect(box().checked).toBeTrue();

    service.answer$.next(style({ hebrewKtivMode: 'as-written', effectiveKtivMode: 'as-written' }));
    fixture.detectChanges();
    expect(box().checked).toBeFalse();
  });

  it('the info button pins the panel open on tap and closes it again', () => {
    bind('book-1', 'he');
    service.answer$.next(style());
    fixture.detectChanges();
    const info = q('ktiv-mode-info')!;

    info.click();
    fixture.detectChanges();
    expect(q('ktiv-mode-info-popover')!.classList).toContain('open');
    expect(info.getAttribute('aria-expanded')).toBe('true');

    info.click();
    fixture.detectChanges();
    expect(q('ktiv-mode-info-popover')!.classList).not.toContain('open');
  });

  it('a book change drops the previous book\'s answer and save error', () => {
    bind('book-1', 'he');
    service.answer$.next(style());
    fixture.detectChanges();
    flip();
    service.writes[0].reply.error(new Error('500'));
    fixture.detectChanges();

    component.bookId = 'book-2';
    component.ngOnChanges({ bookId: new SimpleChange('book-1', 'book-2', false) });
    expect(component.saveFailed).toBeFalse();
    expect(service.watched).toEqual(['book-1', 'book-2']);
  });

  describe('a lock reason from the host', () => {
    function lock(reason: KtivModeLockReason | null): void {
      component.lockReason = reason;
      fixture.detectChanges();
    }

    function shown(): void {
      bind('book-1', 'he');
      service.answer$.next(style());
      fixture.detectChanges();
    }

    it('disables the box and states the reason beside it, wired to the box', () => {
      shown();
      lock('whole-book-proofread');

      expect(box().disabled).toBeTrue();
      const reason = q('ktiv-mode-locked')!;
      expect(reason.textContent!.trim()).toBe(RUN_STRINGS_HE.ktivLockedWholeBookRun);
      expect(box().getAttribute('aria-describedby')).toBe(`${reason.id} ${q('ktiv-mode-info-popover')!.id}`);
    });

    it('a flip while locked puts the box back and writes nothing', () => {
      shown();
      lock('whole-book-proofread');

      flip();

      expect(service.writes).toEqual([]);
      expect(box().checked).toBeTrue();
      expect(component.saving).toBeFalse();
    });

    it('null unlocks: the box is enabled, the reason is gone, the box is described by the info alone', () => {
      shown();
      lock('whole-book-proofread');
      lock(null);

      expect(box().disabled).toBeFalse();
      expect(q('ktiv-mode-locked')).toBeNull();
      expect(box().getAttribute('aria-describedby')).toBe(q('ktiv-mode-info-popover')!.id);
      flip();
      expect(service.writes.map(w => w.mode)).toEqual(['as-written']);
    });

    it('a save in flight when the lock arrives lands with the box still locked', () => {
      shown();
      flip();
      lock('whole-book-proofread');
      expect(box().disabled).toBeTrue();
      expect(box().getAttribute('aria-busy')).toBe('true');
      expect(q('ktiv-mode-locked')).not.toBeNull();

      service.writes[0].reply.next(style({ hebrewKtivMode: 'as-written', effectiveKtivMode: 'as-written' }));
      fixture.detectChanges();

      expect(box().checked).toBeFalse();
      expect(box().disabled).toBeTrue();
      expect(box().getAttribute('aria-busy')).toBe('false');
    });

    it('a save in flight when the lock arrives fails with the box back on the book\'s mode, still locked', () => {
      shown();
      flip();
      lock('whole-book-proofread');

      service.writes[0].reply.error(new Error('500'));
      fixture.detectChanges();

      expect(box().checked).toBeTrue();
      expect(box().disabled).toBeTrue();
      expect(q('ktiv-mode-save-error')).not.toBeNull();
      expect(q('ktiv-mode-locked')).not.toBeNull();
    });

    it('a lock arriving with the info panel pinned open leaves it open and the info button usable', () => {
      shown();
      q('ktiv-mode-info')!.click();
      fixture.detectChanges();

      lock('whole-book-proofread');

      expect(q('ktiv-mode-info-popover')!.classList).toContain('open');
      expect((q('ktiv-mode-info') as HTMLButtonElement).disabled).toBeFalse();
      q('ktiv-mode-info')!.click();
      fixture.detectChanges();
      expect(q('ktiv-mode-info-popover')!.classList).not.toContain('open');
    });

    it('a book change keeps the host\'s lock: the lock is the host\'s input, not book state', () => {
      shown();
      lock('whole-book-proofread');

      component.bookId = 'book-2';
      component.ngOnChanges({ bookId: new SimpleChange('book-1', 'book-2', false) });
      service.answer$.next(style());
      fixture.detectChanges();

      expect(box().disabled).toBeTrue();
      expect(q('ktiv-mode-locked')).not.toBeNull();
    });

    it('two controls for one book: each follows its own host\'s lock, and the unlocked one\'s save repaints the locked one', () => {
      shown();
      lock('whole-book-proofread');
      const other = TestBed.createComponent(KtivModeToggleComponent);
      other.componentInstance.bookId = 'book-1';
      other.componentInstance.bookLanguage = 'he';
      other.componentInstance.ngOnChanges({
        bookId: new SimpleChange(null, 'book-1', true),
        bookLanguage: new SimpleChange(null, 'he', true),
      });
      other.detectChanges();
      const otherBox = other.nativeElement.querySelector('[data-testid="ktiv-mode-checkbox"]') as HTMLInputElement;
      expect(otherBox.disabled).toBeFalse();

      otherBox.checked = false;
      otherBox.dispatchEvent(new Event('change'));
      service.writes[0].reply.next(style({ hebrewKtivMode: 'as-written', effectiveKtivMode: 'as-written' }));
      fixture.detectChanges();
      other.detectChanges();

      expect(box().checked).toBeFalse();
      expect(box().disabled).toBeTrue();
      other.destroy();
    });

    it('teardown while locked with a save in flight throws nothing; the save still lands on the shared answer', () => {
      shown();
      flip();
      lock('whole-book-proofread');

      expect(() => fixture.destroy()).not.toThrow();
      expect(() => service.writes[0].reply.next(style({ hebrewKtivMode: 'as-written', effectiveKtivMode: 'as-written' }))).not.toThrow();
      expect(service.answer$.value?.effectiveKtivMode).toBe('as-written');
      expect(component.saving).toBeTrue();
    });
  });

  describe('a failed read', () => {
    it('on a Hebrew book: the box disabled in an unknown state, the failure wired to it, and a retry', () => {
      bind('book-1', 'he');
      service.readState$.next({ failed: true, reading: false });
      fixture.detectChanges();

      expect(q('ktiv-mode-toggle')).toBeNull();
      const failedBox = q('ktiv-mode-load-failed-box') as HTMLInputElement;
      expect(failedBox.disabled).toBeTrue();
      expect(failedBox.indeterminate).toBeTrue();
      expect(failedBox.closest('label')!.textContent).toContain(RUN_STRINGS_HE.ktivCheckboxLabel);
      const error = q('ktiv-mode-load-error')!;
      expect(error.textContent!.trim()).toBe(RUN_STRINGS_HE.ktivLoadFailed);
      expect(failedBox.getAttribute('aria-describedby')).toBe(error.id);
      const retry = q('ktiv-mode-retry') as HTMLButtonElement;
      expect(retry.getAttribute('aria-describedby')).toBe(error.id);

      retry.click();
      expect(service.retried).toEqual(['book-1']);
    });

    it('the retry is disabled and busy while a read is in flight, and calls nothing', () => {
      bind('book-1', 'he');
      service.readState$.next({ failed: true, reading: true });
      fixture.detectChanges();
      const retry = q('ktiv-mode-retry') as HTMLButtonElement;
      expect(retry.disabled).toBeTrue();
      expect(retry.getAttribute('aria-busy')).toBe('true');
      component.retryRead();
      expect(service.retried).toEqual([]);
    });

    it('an answer that clears the failure replaces it with the box', () => {
      bind('book-1', 'he');
      service.readState$.next({ failed: true, reading: false });
      fixture.detectChanges();
      service.answer$.next(style());
      service.readState$.next({ failed: false, reading: false });
      fixture.detectChanges();
      expect(q('ktiv-mode-load-failed')).toBeNull();
      expect(box().checked).toBeTrue();
    });

    it('over a provisional answer: the failure and its retry show, never the box', () => {
      bind('book-1', 'he');
      service.answer$.next(style());
      fixture.detectChanges();
      expect(box().checked).toBeTrue();

      service.readState$.next({ failed: true, reading: false });
      fixture.detectChanges();
      expect(q('ktiv-mode-toggle')).toBeNull();
      expect(q('ktiv-mode-load-failed')).not.toBeNull();
      (q('ktiv-mode-retry') as HTMLButtonElement).click();
      expect(service.retried).toEqual(['book-1']);
    });

    it('a non-Hebrew chrome renders nothing', () => {
      bind('book-1', 'en');
      service.readState$.next({ failed: true, reading: false });
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent.trim()).toBe('');
    });
  });

  it('the control\'s strings hold no em-dash and have an English twin', () => {
    for (const key of ['ktivCheckboxLabel', 'ktivCheckboxInfo', 'ktivInfoAria', 'ktivSaveFailed', 'ktivModeMismatchNote', 'ktivLockedWholeBookRun', 'ktivLoadFailed', 'ktivLoadRetry'] as const) {
      expect(RUN_STRINGS_HE[key]).not.toContain(EM_DASH);
      expect(RUN_STRINGS_EN[key]).not.toContain(EM_DASH);
      expect(RUN_STRINGS_EN[key].length).toBeGreaterThan(0);
    }
  });
});
