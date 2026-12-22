import { Injectable } from '@angular/core';
import { BehaviorSubject, Observable, ReplaySubject, Subject, Subscription, finalize, tap } from 'rxjs';
import { BookHebrewStyleDto, HebrewKtivMode, normalizeHebrewKtivMode } from '../models/book';
import { BookService } from './book.service';

/**
 * A book's read, apart from its answer. `failed`: the newest read settled without a usable answer and no
 * answer issued after it has landed; it clears when one lands. An answer held from before that read is then
 * provisional, since the server may hold another mode, so a host shows the failure and its retry instead.
 * `reading`: a read is in flight.
 */
export interface HebrewStyleReadState {
  readonly failed: boolean;
  readonly reading: boolean;
}

interface BookStyleChannel {
  /** The newest accepted answer for the book; null until the first read lands. */
  readonly answer$: BehaviorSubject<BookHebrewStyleDto | null>;
  readonly readState$: BehaviorSubject<HebrewStyleReadState>;
  /** Subscribers of {@link HebrewStyleService.watch} and {@link HebrewStyleService.readState} together. */
  watchers: number;
  /** Monotonic stamp handed to every request for the book, reads and writes alike. */
  seq: number;
  /** Stamp of the answer in {@link answer$}, 0 before one; an answer older than it never repaints. */
  acceptedStamp: number;
  pending: number;
  /** A write was issued while another was outstanding; the book is read again once every write settles. */
  overlapped: boolean;
  read: Subscription | null;
}

/**
 * The book's Hebrew spelling mode, one answer per book shared by every mounted control. The run tab and the
 * dashboard's proofread row both show the mode, so a write from either repaints both, and a dashboard load
 * costs one GET however many controls it mounts.
 *
 * An answer repaints only when its request was issued after the one already shown: a read issued before a
 * write that answers after it carries pre-write state and is dropped, as is an older write answering after
 * a newer one. Per-control state (saving, a failed save) stays in the control that made the call.
 * A write runs to its end whatever its caller does, repainting every watcher and reaching {@link landed$};
 * two writes that overlap may commit in either order on the server, so once both settle the book is read
 * again. A read that fails or answers an unrecognised mode is kept per book on {@link readState}, never as
 * an answer, and {@link retryRead} reads again. The entry for a book lives while a control watches it or a
 * request is outstanding, so a later visit always reads again.
 */
@Injectable({ providedIn: 'root' })
export class HebrewStyleService {
  private readonly channels = new Map<string, BookStyleChannel>();
  private readonly landedWrites = new Subject<string>();

  /**
   * The id of each book a write succeeded for, whether or not a newer answer superseded it. Results computed
   * against the previous mode (`ktivModeStale`) are stale, so a host showing them re-reads.
   */
  readonly landed$: Observable<string> = this.landedWrites.asObservable();

  constructor(private books: BookService) {}

  /**
   * The book's current answer: null until the first read lands, then every accepted read and write. A watch
   * of a book with no answer, no read in flight and no failed read starts the read; a failed read is
   * reported on {@link readState}, never as an answer.
   */
  watch(bookId: string): Observable<BookHebrewStyleDto | null> {
    return new Observable<BookHebrewStyleDto | null>((subscriber) => {
      const channel = this.channelFor(bookId);
      channel.watchers++;
      const inner = channel.answer$.subscribe(subscriber);
      if (channel.answer$.value === null && !channel.read && !channel.readState$.value.failed) {
        this.startRead(bookId, channel);
      }
      return () => {
        inner.unsubscribe();
        this.leave(bookId, channel);
      };
    });
  }

  /** The book's read state. Subscribing keeps the book's entry alive as a watch does, but starts no read. */
  readState(bookId: string): Observable<HebrewStyleReadState> {
    return new Observable<HebrewStyleReadState>((subscriber) => {
      const channel = this.channelFor(bookId);
      channel.watchers++;
      const inner = channel.readState$.subscribe(subscriber);
      return () => {
        inner.unsubscribe();
        this.leave(bookId, channel);
      };
    });
  }

  /**
   * Reads a book whose last read failed again, also when it holds a provisional answer. A no-op while a read
   * for the book is in flight, when no read failed, and when nobody watches the book.
   */
  retryRead(bookId: string): void {
    const channel = this.channels.get(bookId);
    if (!channel || channel.watchers === 0 || channel.read || !channel.readState$.value.failed) return;
    this.startRead(bookId, channel);
  }

  /**
   * Stores the mode (null follows the app default). The write starts at the call and completes even when
   * nobody subscribes or the caller unsubscribes; the returned stream replays its outcome to the caller.
   */
  setMode(bookId: string, mode: HebrewKtivMode | null): Observable<BookHebrewStyleDto> {
    const channel = this.channelFor(bookId);
    const stamp = ++channel.seq;
    if (channel.pending > 0) channel.overlapped = true;
    channel.pending++;
    const outcome = new ReplaySubject<BookHebrewStyleDto>(1);
    this.books.patchHebrewStyle(bookId, mode).pipe(
      tap((dto) => {
        this.accept(bookId, channel, stamp, dto);
        this.landedWrites.next(bookId);
      }),
      finalize(() => this.settleWrite(bookId, channel))
    ).subscribe(outcome);
    return outcome.asObservable();
  }

  private channelFor(bookId: string): BookStyleChannel {
    let channel = this.channels.get(bookId);
    if (!channel) {
      channel = {
        answer$: new BehaviorSubject<BookHebrewStyleDto | null>(null),
        readState$: new BehaviorSubject<HebrewStyleReadState>({ failed: false, reading: false }),
        watchers: 0,
        seq: 0,
        acceptedStamp: 0,
        pending: 0,
        overlapped: false,
        read: null,
      };
      this.channels.set(bookId, channel);
    }
    return channel;
  }

  private leave(bookId: string, channel: BookStyleChannel): void {
    channel.watchers--;
    if (channel.watchers === 0) this.stopRead(channel);
    this.evictIfIdle(bookId, channel);
  }

  private startRead(bookId: string, channel: BookStyleChannel): void {
    const stamp = ++channel.seq;
    setReadState(channel, { failed: channel.readState$.value.failed, reading: true });
    // The read failed unless it, or a request issued after it, left an accepted answer: an error, an
    // unrecognised answer and a cached answer older than the read all count as failed.
    const settle = () => {
      channel.read = null;
      setReadState(channel, { failed: channel.acceptedStamp < stamp, reading: false });
    };
    const read = this.books.getHebrewStyle(bookId).subscribe({
      next: (dto) => this.accept(bookId, channel, stamp, dto),
      error: settle,
      complete: settle,
    });
    // A source that settles synchronously has already run its callbacks; keep only a read still in flight.
    if (!read.closed) channel.read = read;
  }

  private stopRead(channel: BookStyleChannel): void {
    channel.read?.unsubscribe();
    channel.read = null;
    setReadState(channel, { failed: channel.readState$.value.failed, reading: false });
  }

  private accept(bookId: string, channel: BookStyleChannel, stamp: number, dto: BookHebrewStyleDto): void {
    if (this.channels.get(bookId) !== channel || stamp < channel.acceptedStamp) return;
    const normalized = normalizeStyle(dto);
    if (!normalized) return;
    channel.acceptedStamp = stamp;
    channel.answer$.next(normalized);
    setReadState(channel, { failed: false, reading: channel.readState$.value.reading });
  }

  private settleWrite(bookId: string, channel: BookStyleChannel): void {
    channel.pending--;
    if (channel.pending === 0 && channel.overlapped) {
      channel.overlapped = false;
      if (channel.watchers > 0 && this.channels.get(bookId) === channel) {
        this.stopRead(channel);
        this.startRead(bookId, channel);
      }
    }
    this.evictIfIdle(bookId, channel);
  }

  private evictIfIdle(bookId: string, channel: BookStyleChannel): void {
    if (channel.watchers > 0 || channel.pending > 0) return;
    if (this.channels.get(bookId) === channel) this.channels.delete(bookId);
  }
}

function setReadState(channel: BookStyleChannel, next: HebrewStyleReadState): void {
  const current = channel.readState$.value;
  if (current.failed !== next.failed || current.reading !== next.reading) channel.readState$.next(next);
}

/** A wire answer with known mode tokens, or null when the effective mode is unrecognised. */
function normalizeStyle(dto: BookHebrewStyleDto | null | undefined): BookHebrewStyleDto | null {
  const effective = normalizeHebrewKtivMode(dto?.effectiveKtivMode);
  if (!dto || !effective) return null;
  return {
    hebrewKtivMode: normalizeHebrewKtivMode(dto.hebrewKtivMode),
    effectiveKtivMode: effective,
    defaultKtivMode: normalizeHebrewKtivMode(dto.defaultKtivMode) ?? effective,
    appliesToBook: dto.appliesToBook === true,
    ktivModeChangedAt: dto.ktivModeChangedAt ?? null,
  };
}
