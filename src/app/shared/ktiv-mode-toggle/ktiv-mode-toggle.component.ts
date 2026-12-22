import { ChangeDetectorRef, Component, Input, OnChanges, OnDestroy, SimpleChanges } from '@angular/core';
import { Subscription } from 'rxjs';
import { BookHebrewStyleDto, HebrewKtivMode } from '../../core/models/book';
import { HebrewStyleService } from '../../core/services/hebrew-style.service';
import { RunChromeLang, RunStringKey, runChromeLang, runString } from '../../core/i18n/run-strings';

let popoverSeq = 0;

/** Why the host locks the mode, worded by the toggle. `whole-book-proofread`: a whole-book run is starting or running. */
export type KtivModeLockReason = 'whole-book-proofread';

const LOCK_REASON_KEYS: Record<KtivModeLockReason, RunStringKey> = {
  'whole-book-proofread': 'ktivLockedWholeBookRun',
};

/**
 * The book's Hebrew spelling mode as one checkbox: checked enforces the Academy's full spelling
 * (`academy-male`), unchecked keeps the author's spelling (`as-written`). It shows the EFFECTIVE mode, so a
 * book that never chose one shows the app default. Rendered only for a book the server says the mode applies
 * to (a Hebrew book); an English book never reads it. On Hebrew chrome a failed read renders the box disabled
 * in an unknown state, with the failure and a retry, also over a provisional answer the read left behind.
 * The answer is shared per book through {@link HebrewStyleService}, so every mounted copy shows the same
 * value and a save repaints all of them.
 * A choice equal to the app default (`defaultKtivMode`) is stored as null, so the book keeps following the
 * default; any other choice is stored explicitly. A save outlives this control: the service completes it,
 * and a host showing results re-reads them on `HebrewStyleService.landed$`. Unmounting or a book change
 * drops only this control's own reaction.
 */
@Component({
  selector: 'app-ktiv-mode-toggle',
  standalone: true,
  templateUrl: './ktiv-mode-toggle.component.html',
  styleUrl: './ktiv-mode-toggle.component.scss',
})
export class KtivModeToggleComponent implements OnChanges, OnDestroy {
  @Input() bookId: string | null = null;
  /** Book language: chrome language and `[dir]`. Only a Hebrew-chrome book reads the mode at all. */
  @Input() bookLanguage: string | null = null;
  /**
   * The host's reason the mode cannot change now; null = unlocked. Locked, the box is disabled with the reason
   * beside it, and a flip is put back. The API reads the mode as each unit of a run is merged, so a change
   * during a whole-book run would split that run between two modes.
   */
  @Input() lockReason: KtivModeLockReason | null = null;

  /** The book's shared answer; null until it is read. Provisional while {@link readFailed}. */
  style: BookHebrewStyleDto | null = null;
  /** The book's newest read failed and no newer answer has landed. */
  readFailed = false;
  /** A read of the book is in flight; the retry button is disabled meanwhile. */
  reading = false;
  /** This control's save is in flight; the checkbox is disabled meanwhile. */
  saving = false;
  /** This control's last save failed; cleared by the next attempt and by a book change. */
  saveFailed = false;
  /** The info panel is pinned open (tap or click); hover and focus show it without the pin. */
  infoOpen = false;
  readonly popoverId = `ktiv-mode-info-${++popoverSeq}`;
  readonly lockId = `${this.popoverId}-lock`;
  readonly loadErrorId = `${this.popoverId}-load-error`;

  private watchSub: Subscription | null = null;
  private readSub: Subscription | null = null;
  private saveSub: Subscription | null = null;

  constructor(private hebrewStyle: HebrewStyleService, private cdr: ChangeDetectorRef) {}

  get lang(): RunChromeLang {
    return runChromeLang(this.bookLanguage);
  }

  get dir(): 'rtl' | 'ltr' {
    return this.lang === 'en' ? 'ltr' : 'rtl';
  }

  get visible(): boolean {
    return this.lang === 'he' && !this.readFailed && !!this.style?.appliesToBook;
  }

  get loadFailed(): boolean {
    return this.lang === 'he' && this.readFailed;
  }

  get checked(): boolean {
    return this.style?.effectiveKtivMode === 'academy-male';
  }

  get lockText(): string {
    return this.lockReason ? this.t(LOCK_REASON_KEYS[this.lockReason]) : '';
  }

  /** The lock reason first, when there is one, then the info text. */
  get describedBy(): string {
    return this.lockReason ? `${this.lockId} ${this.popoverId}` : this.popoverId;
  }

  t(key: RunStringKey): string {
    return runString(this.lang, key);
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (!changes['bookId'] && !changes['bookLanguage']) return;
    this.unsubscribe();
    this.style = null;
    this.readFailed = false;
    this.reading = false;
    this.saving = false;
    this.saveFailed = false;
    this.infoOpen = false;
    const bookId = this.bookId;
    if (!bookId || this.lang !== 'he') return;
    this.watchSub = this.hebrewStyle.watch(bookId).subscribe((style) => {
      if (this.bookId !== bookId) return;
      this.style = style;
      this.cdr.markForCheck();
    });
    this.readSub = this.hebrewStyle.readState(bookId).subscribe((state) => {
      if (this.bookId !== bookId) return;
      this.readFailed = state.failed;
      this.reading = state.reading;
      this.cdr.markForCheck();
    });
  }

  ngOnDestroy(): void {
    this.unsubscribe();
  }

  /** The author flipped the box. The DOM already shows the new state; a failed save puts the shared one back. */
  onToggle(box: HTMLInputElement): void {
    const bookId = this.bookId;
    if (!bookId || this.saving || this.lockReason || !this.style) {
      box.checked = this.checked;
      return;
    }
    const chosen: HebrewKtivMode = box.checked ? 'academy-male' : 'as-written';
    const mode = chosen === this.style.defaultKtivMode ? null : chosen;
    this.saving = true;
    this.saveFailed = false;
    this.saveSub?.unsubscribe();
    this.saveSub = this.hebrewStyle.setMode(bookId, mode).subscribe({
      next: () => {
        if (this.bookId !== bookId) return;
        this.saving = false;
        box.checked = this.checked;
        this.cdr.markForCheck();
      },
      error: () => {
        if (this.bookId !== bookId) return;
        this.saving = false;
        this.saveFailed = true;
        box.checked = this.checked;
        this.cdr.markForCheck();
      },
    });
  }

  retryRead(): void {
    if (this.bookId && !this.reading) this.hebrewStyle.retryRead(this.bookId);
  }

  toggleInfo(): void {
    this.infoOpen = !this.infoOpen;
  }

  private unsubscribe(): void {
    this.watchSub?.unsubscribe();
    this.readSub?.unsubscribe();
    this.saveSub?.unsubscribe();
    this.watchSub = this.readSub = this.saveSub = null;
  }
}
