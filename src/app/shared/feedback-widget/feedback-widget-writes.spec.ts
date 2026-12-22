/**
 * The feedback widget's three writes (vote, retract, note save) while something else happens: the widget is
 * destroyed, its target changes, a second vote overlaps the first, or the note is edited. Every request is held
 * open across the event, because each rule here is about that window.
 */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ChangeDetectorRef } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, TestRequest, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';

import { FeedbackWidgetComponent } from './feedback-widget.component';
import { FeedbackDto } from '../../core/models/feedback';

const TARGET = '11111111-1111-1111-1111-111111111111';
const OTHER_TARGET = '22222222-2222-2222-2222-222222222222';
const NOTE = 'the reason in the reader\'s words';

type Write = 'vote' | 'retract' | 'saveNote';
type Answer = 'success' | 'failure';
const WRITES: Write[] = ['vote', 'retract', 'saveNote'];
const ANSWERS: Answer[] = ['success', 'failure'];

describe('FeedbackWidgetComponent writes in flight', () => {
  let fixture: ComponentFixture<FeedbackWidgetComponent>;
  let widget: FeedbackWidgetComponent;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [FeedbackWidgetComponent],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(FeedbackWidgetComponent);
    widget = fixture.componentInstance;
    fixture.componentRef.setInput('targetId', TARGET);
    fixture.detectChanges();
  });

  afterEach(() => http.verify());

  function row(over: Partial<FeedbackDto> = {}): FeedbackDto {
    return { id: 'fb-1', targetId: TARGET, verdict: 'down', text: null, ...over } as FeedbackDto;
  }

  function click(testId: string): void {
    (fixture.nativeElement.querySelector(`[data-testid="${testId}"]`) as HTMLButtonElement).click();
    fixture.detectChanges();
  }

  const input = () => fixture.nativeElement.querySelector('.fw-note-input') as HTMLTextAreaElement;

  function type(text: string): void {
    input().value = text;
    input().dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  const posted = () => http.expectOne(r => r.method === 'POST' && r.url === '/api/feedback');

  /** Presses the real controls until `write` is on the wire, and returns its open request. */
  async function start(write: Write): Promise<TestRequest> {
    click('fw-down');
    if (write === 'vote') return posted();
    posted().flush(row());
    fixture.detectChanges();
    if (write === 'retract') {
      click('fw-down');
      return http.expectOne(r => r.method === 'DELETE' && r.url === '/api/feedback/fb-1');
    }
    await fixture.whenStable();
    type(NOTE);
    click('fw-note-save');
    return posted();
  }

  function answer(request: TestRequest, write: Write, how: Answer): void {
    if (how === 'failure') request.flush('boom', { status: 500, statusText: 'Server Error' });
    else if (write === 'retract') request.flush(null, { status: 204, statusText: 'No Content' });
    else request.flush(row({ text: write === 'saveNote' ? NOTE : null }));
  }

  function state(): unknown {
    const { saved, verdict, failure, thanks, noteOpen, noteDraft, savingNote } = widget;
    return { saved, verdict, failure, thanks, noteOpen, noteDraft, savingNote };
  }

  for (const write of WRITES) {
    for (const how of ANSWERS) {
      it(`${write}: finishes after the widget is destroyed, and its ${how} touches nothing`, async () => {
        const request = await start(write);
        const cdr = (widget as unknown as { cdr: ChangeDetectorRef }).cdr;

        fixture.destroy();

        expect(request.cancelled).withContext('the write outlives the widget').toBeFalse();
        const mark = spyOn(cdr, 'markForCheck');
        const detect = spyOn(cdr, 'detectChanges');
        const before = state();
        expect(() => answer(request, write, how)).not.toThrow();
        expect(state()).toEqual(before);
        expect(mark).not.toHaveBeenCalled();
        expect(detect).not.toHaveBeenCalled();
      });

      it(`${write}: finishes after the target changes, and its ${how} leaves the new target unvoted`, async () => {
        const request = await start(write);

        fixture.componentRef.setInput('targetId', OTHER_TARGET);
        fixture.detectChanges();
        expect(request.cancelled).toBeFalse();
        answer(request, write, how);
        fixture.detectChanges();

        expect(state()).toEqual({
          saved: null, verdict: null, failure: null, thanks: false, noteOpen: false, noteDraft: '', savingNote: false,
        });
        expect(fixture.nativeElement.querySelector('[aria-pressed="true"]')).toBeNull();
      });
    }
  }

  for (const order of ['first then second', 'second then first'] as const) {
    it(`two overlapping votes settle on the second when the answers arrive ${order}`, () => {
      click('fw-up');
      const first = posted();
      click('fw-down');
      const second = posted();
      expect(first.cancelled).withContext('a newer vote does not abort the older').toBeFalse();

      const answers = [
        () => first.flush(row({ verdict: 'up' })),
        () => second.flush(row({ verdict: 'down' })),
      ];
      if (order === 'second then first') answers.reverse();
      for (const give of answers) {
        give();
        fixture.detectChanges();
        expect(widget.verdict).toBe('down');
      }
      expect(widget.saved?.verdict).toBe('down');
      expect(widget.failure).toBeNull();
    });
  }

  it('two overlapping votes both finish when the widget is destroyed', () => {
    click('fw-up');
    const first = posted();
    click('fw-down');
    const second = posted();
    fixture.destroy();
    expect([first.cancelled, second.cancelled]).toEqual([false, false]);
    second.flush(row());
    first.flush(row({ verdict: 'up' }));
    expect(widget.saved).toBeNull();
  });

  for (const how of ANSWERS) {
    it(`an edit made while the note is saving is kept through the save's ${how}`, async () => {
      const request = await start('saveNote');
      // The lock reaches the textarea in a microtask, so one more keystroke can still land.
      type(`${NOTE}, and more`);
      await fixture.whenStable();
      expect(input().disabled).withContext('locked from here on').toBeTrue();
      expect(request.request.body.text).withContext('the save carries what was pressed').toBe(NOTE);

      answer(request, 'saveNote', how);
      fixture.detectChanges();

      expect(widget.savingNote).toBeFalse();
      expect(widget.noteOpen).toBe(how === 'failure');
      expect(widget.saved?.text ?? null).toBe(how === 'success' ? NOTE : null);
      if (how === 'success') click('fw-note-open');
      await fixture.whenStable();
      expect(input().value).toBe(`${NOTE}, and more`);
    });
  }
});
