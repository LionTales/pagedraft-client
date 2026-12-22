import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController, TestRequest } from '@angular/common/http/testing';
import { HttpRequest } from '@angular/common/http';
import { Subscription } from 'rxjs';
import { HebrewStyleReadState, HebrewStyleService } from './hebrew-style.service';
import { BookHebrewStyleDto } from '../models/book';

function dto(overrides: Partial<BookHebrewStyleDto> = {}): BookHebrewStyleDto {
  return {
    hebrewKtivMode: null,
    effectiveKtivMode: 'academy-male',
    defaultKtivMode: 'academy-male',
    appliesToBook: true,
    ktivModeChangedAt: null,
    ...overrides,
  };
}

const route = (bookId: string) => `/api/books/${bookId}/hebrew-style`;
const isRead = (bookId: string) => (r: HttpRequest<unknown>) => r.method === 'GET' && r.url === route(bookId);
const isWrite = (bookId: string) => (r: HttpRequest<unknown>) => r.method === 'PATCH' && r.url === route(bookId);

describe('HebrewStyleService', () => {
  let service: HebrewStyleService;
  let http: HttpTestingController;
  let subs: Subscription[];

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [HttpClientTestingModule] });
    service = TestBed.inject(HebrewStyleService);
    http = TestBed.inject(HttpTestingController);
    subs = [];
  });

  afterEach(() => {
    subs.forEach(s => s.unsubscribe());
    http.verify();
  });

  function mount(bookId = 'book-1'): (BookHebrewStyleDto | null)[] {
    const seen: (BookHebrewStyleDto | null)[] = [];
    subs.push(service.watch(bookId).subscribe(v => seen.push(v)));
    return seen;
  }

  function reads(bookId = 'book-1'): TestRequest[] {
    return http.match(isRead(bookId));
  }

  it('two mounted controls for one book cost one GET and both see its answer', () => {
    const a = mount();
    const b = mount();
    const pending = reads();
    expect(pending.length).toBe(1);

    pending[0].flush(dto({ effectiveKtivMode: 'as-written', hebrewKtivMode: 'as-written' }));

    expect(a[a.length - 1]?.effectiveKtivMode).toBe('as-written');
    expect(b[b.length - 1]?.effectiveKtivMode).toBe('as-written');
  });

  it('a control mounting beside one already showing the answer adopts it without a second GET', () => {
    mount();
    reads()[0].flush(dto());
    const late = mount();
    expect(reads().length).toBe(0);
    expect(late[late.length - 1]?.effectiveKtivMode).toBe('academy-male');
  });

  it('one control\'s write repaints every control mounted on the book', () => {
    const a = mount();
    const b = mount();
    reads()[0].flush(dto());

    subs.push(service.setMode('book-1', 'as-written').subscribe());
    const write = http.expectOne(isWrite('book-1'));
    expect(write.request.body).toEqual({ hebrewKtivMode: 'as-written' });
    write.flush(dto({ hebrewKtivMode: 'as-written', effectiveKtivMode: 'as-written' }));

    expect(a[a.length - 1]?.effectiveKtivMode).toBe('as-written');
    expect(b[b.length - 1]?.effectiveKtivMode).toBe('as-written');
  });

  it('PATCHes null to clear the stored mode', () => {
    subs.push(service.setMode('book-1', null).subscribe());
    const write = http.expectOne(isWrite('book-1'));
    expect(write.request.body).toEqual({ hebrewKtivMode: null });
    write.flush(dto());
  });

  it('a read issued before a write and answering after it cannot repaint the book, and is no failure', () => {
    const a = mount();
    const states = readStates();
    const read = reads()[0];
    subs.push(service.setMode('book-1', 'as-written').subscribe());
    http.expectOne(isWrite('book-1')).flush(dto({ hebrewKtivMode: 'as-written', effectiveKtivMode: 'as-written' }));

    read.flush(dto({ effectiveKtivMode: 'academy-male' }));

    expect(a[a.length - 1]?.effectiveKtivMode).toBe('as-written');
    expect(states[states.length - 1]).toEqual({ failed: false, reading: false });
  });

  it('an older write answering after a newer one cannot repaint the book', () => {
    const a = mount();
    reads()[0].flush(dto());
    subs.push(service.setMode('book-1', 'as-written').subscribe());
    subs.push(service.setMode('book-1', 'academy-male').subscribe());
    const [older, newer] = http.match(isWrite('book-1'));

    newer.flush(dto({ hebrewKtivMode: 'academy-male', effectiveKtivMode: 'academy-male' }));
    older.flush(dto({ hebrewKtivMode: 'as-written', effectiveKtivMode: 'as-written' }));

    expect(a[a.length - 1]?.effectiveKtivMode).toBe('academy-male');
    reads()[0].flush(dto({ hebrewKtivMode: 'academy-male', effectiveKtivMode: 'academy-male' }));
  });

  it('a write runs to its end after its caller unsubscribes, and reaches the hosts', () => {
    const a = mount();
    reads()[0].flush(dto());
    const landed: string[] = [];
    subs.push(service.landed$.subscribe(id => landed.push(id)));
    service.setMode('book-1', 'as-written').subscribe().unsubscribe();

    const write = http.expectOne(isWrite('book-1'));
    expect(write.cancelled).toBeFalse();
    write.flush(dto({ hebrewKtivMode: 'as-written', effectiveKtivMode: 'as-written' }));

    expect(a[a.length - 1]?.effectiveKtivMode).toBe('as-written');
    expect(landed).toEqual(['book-1']);
  });

  it('a failed write publishes nothing and errors to its caller only', () => {
    const a = mount();
    reads()[0].flush(dto());
    const before = a.length;
    let failed = false;
    subs.push(service.setMode('book-1', 'as-written').subscribe({ error: () => { failed = true; } }));
    http.expectOne(isWrite('book-1')).flush({}, { status: 500, statusText: 'Server Error' });

    expect(failed).toBeTrue();
    expect(a.length).toBe(before);
    expect(a[a.length - 1]?.effectiveKtivMode).toBe('academy-male');
  });

  it('an answer is kept per book: a write to one book never reaches another', () => {
    const one = mount('book-1');
    const two = mount('book-2');
    reads('book-1')[0].flush(dto());
    reads('book-2')[0].flush(dto());
    subs.push(service.setMode('book-1', 'as-written').subscribe());
    http.expectOne(isWrite('book-1')).flush(dto({ hebrewKtivMode: 'as-written', effectiveKtivMode: 'as-written' }));

    expect(one[one.length - 1]?.effectiveKtivMode).toBe('as-written');
    expect(two[two.length - 1]?.effectiveKtivMode).toBe('academy-male');
  });

  it('a later visit reads again once every control has unmounted', () => {
    mount();
    reads()[0].flush(dto());
    subs.forEach(s => s.unsubscribe());
    subs = [];

    mount();
    expect(reads().length).toBe(1);
  });

  function readStates(bookId = 'book-1'): HebrewStyleReadState[] {
    const seen: HebrewStyleReadState[] = [];
    subs.push(service.readState(bookId).subscribe(v => seen.push(v)));
    return seen;
  }

  const serverError = { status: 500, statusText: 'Server Error' };

  it('a failed read leaves null, is reported on readState, and a control joining it reads nothing', () => {
    const a = mount();
    const states = readStates();
    expect(states[states.length - 1]).toEqual({ failed: false, reading: true });
    reads()[0].flush({}, serverError);
    expect(a[a.length - 1]).toBeNull();
    expect(states[states.length - 1]).toEqual({ failed: true, reading: false });

    mount();
    expect(reads().length).toBe(0);
  });

  it('retryRead reads a failed book once, and its answer clears the failure', () => {
    const a = mount();
    const states = readStates();
    reads()[0].flush({}, serverError);

    service.retryRead('book-1');
    service.retryRead('book-1');
    const retry = reads();
    expect(retry.length).toBe(1);
    expect(states[states.length - 1]).toEqual({ failed: true, reading: true });

    retry[0].flush(dto());
    expect(a[a.length - 1]?.effectiveKtivMode).toBe('academy-male');
    expect(states[states.length - 1]).toEqual({ failed: false, reading: false });
  });

  it('retryRead reads nothing for a book with an answer, a book nobody watches, or a book never read', () => {
    mount();
    reads()[0].flush(dto());
    service.retryRead('book-1');
    service.retryRead('book-2');
    expect(reads().length).toBe(0);
    expect(reads('book-2').length).toBe(0);
  });

  /** Two overlapping writes whose answers landed newer first; the reconciliation read is left in flight. */
  function overlappedWrites(): { seen: (BookHebrewStyleDto | null)[]; states: HebrewStyleReadState[] } {
    const seen = mount();
    const states = readStates();
    reads()[0].flush(dto());
    subs.push(service.setMode('book-1', 'as-written').subscribe());
    subs.push(service.setMode('book-1', 'academy-male').subscribe());
    const [older, newer] = http.match(isWrite('book-1'));
    newer.flush(dto({ hebrewKtivMode: 'academy-male' }));
    older.flush(dto({ hebrewKtivMode: 'as-written', effectiveKtivMode: 'as-written' }));
    expect(states[states.length - 1]).toEqual({ failed: false, reading: true });
    return { seen, states };
  }

  it('a failed reconciliation after overlapping writes keeps the answer provisional and reports a failure', () => {
    const { seen, states } = overlappedWrites();

    reads()[0].flush({}, serverError);
    expect(seen[seen.length - 1]?.effectiveKtivMode).toBe('academy-male');
    expect(states[states.length - 1]).toEqual({ failed: true, reading: false });
    mount();
    expect(reads().length).toBe(0);
  });

  it('retryRead re-reads a failed reconciliation, and the stored mode replaces the provisional answer', () => {
    const { seen, states } = overlappedWrites();
    reads()[0].flush({}, serverError);

    service.retryRead('book-1');
    const retry = reads();
    expect(retry.length).toBe(1);
    expect(states[states.length - 1]).toEqual({ failed: true, reading: true });

    retry[0].flush(dto({ hebrewKtivMode: 'as-written', effectiveKtivMode: 'as-written' }));
    expect(seen[seen.length - 1]?.effectiveKtivMode).toBe('as-written');
    expect(states[states.length - 1]).toEqual({ failed: false, reading: false });
  });

  it('a reconciliation answering an unrecognised mode is a failure too', () => {
    const { seen, states } = overlappedWrites();
    reads()[0].flush({ ...dto(), effectiveKtivMode: 'something-else' });
    expect(seen[seen.length - 1]?.effectiveKtivMode).toBe('academy-male');
    expect(states[states.length - 1]).toEqual({ failed: true, reading: false });
  });

  it('a write landing after a failed reconciliation is the stored mode and clears the failure', () => {
    const { seen, states } = overlappedWrites();
    reads()[0].flush({}, serverError);
    subs.push(service.setMode('book-1', 'as-written').subscribe());
    http.expectOne(isWrite('book-1')).flush(dto({ hebrewKtivMode: 'as-written', effectiveKtivMode: 'as-written' }));

    expect(seen[seen.length - 1]?.effectiveKtivMode).toBe('as-written');
    expect(states[states.length - 1]).toEqual({ failed: false, reading: false });
    expect(reads().length).toBe(0);
  });

  it('a write issued during the reconciliation and landing before it fails leaves no failure', () => {
    const { seen, states } = overlappedWrites();
    subs.push(service.setMode('book-1', 'as-written').subscribe());
    http.expectOne(isWrite('book-1')).flush(dto({ hebrewKtivMode: 'as-written', effectiveKtivMode: 'as-written' }));

    reads()[0].flush({}, serverError);
    expect(seen[seen.length - 1]?.effectiveKtivMode).toBe('as-written');
    expect(states[states.length - 1]).toEqual({ failed: false, reading: false });
  });

  it('a first read failing after a write issued after it landed keeps the write\'s answer and reports no failure', () => {
    const a = mount();
    const states = readStates();
    subs.push(service.setMode('book-1', 'as-written').subscribe());
    http.expectOne(isWrite('book-1')).flush(dto({ hebrewKtivMode: 'as-written', effectiveKtivMode: 'as-written' }));

    reads()[0].flush({}, serverError);
    expect(a[a.length - 1]?.effectiveKtivMode).toBe('as-written');
    expect(states[states.length - 1]).toEqual({ failed: false, reading: false });
  });

  it('a landed write clears a failed read', () => {
    mount();
    const states = readStates();
    reads()[0].flush({}, serverError);
    subs.push(service.setMode('book-1', 'as-written').subscribe());
    http.expectOne(isWrite('book-1')).flush(dto({ hebrewKtivMode: 'as-written', effectiveKtivMode: 'as-written' }));
    expect(states[states.length - 1]).toEqual({ failed: false, reading: false });
  });

  it('a failed read is not kept once every control has unmounted: the next visit reads again', () => {
    mount();
    readStates();
    reads()[0].flush({}, serverError);
    subs.forEach(s => s.unsubscribe());
    subs = [];

    mount();
    const again = reads();
    expect(again.length).toBe(1);
    again[0].flush(dto());
  });

  it('an answer with no default mode (an older server) takes its effective mode as the default', () => {
    const a = mount();
    const { defaultKtivMode, ...older } = dto({ hebrewKtivMode: 'as-written', effectiveKtivMode: 'as-written' });
    reads()[0].flush(older);

    expect(defaultKtivMode).toBe('academy-male');
    expect(a[a.length - 1]?.defaultKtivMode).toBe('as-written');
  });

  it('a first answer whose effective mode is unrecognised is ignored and reported as a retryable failure', () => {
    const a = mount();
    const states = readStates();
    reads()[0].flush({ ...dto(), effectiveKtivMode: 'something-else' });
    expect(a[a.length - 1]).toBeNull();
    expect(states[states.length - 1]).toEqual({ failed: true, reading: false });

    service.retryRead('book-1');
    const retry = reads();
    expect(retry.length).toBe(1);
    retry[0].flush(dto());
    expect(a[a.length - 1]?.effectiveKtivMode).toBe('academy-male');
    expect(states[states.length - 1]).toEqual({ failed: false, reading: false });
  });
});
