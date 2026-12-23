import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { SimpleChange } from '@angular/core';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import {
  CHECK_AGAIN_BUDGET_MS, TIER_TOGGLE_LABELS_EN, TIER_TOGGLE_LABELS_HE, TierToggleComponent,
} from './tier-toggle.component';
import { AiTierReadiness, BookAiTierDto, BookAiTierTaskDto } from '../../core/models/book';
import { AiTierService } from '../../core/services/ai-tier.service';
import { fixedTierState } from '../../core/utils/fixed-tier';

function row(overrides: Partial<BookAiTierTaskDto> = {}): BookAiTierTaskDto {
  return {
    task: 'Proofread', storedTier: null, effectiveTier: 'thinking', thinkingReadiness: 'ready',
    fallbackActive: false, tierFixed: true, ...overrides,
  };
}

function dto(proofread: BookAiTierTaskDto, overrides: Partial<BookAiTierDto> = {}): BookAiTierDto {
  const choice = { storedTier: null, effectiveTier: 'fast', fallbackActive: false, tierFixed: false } as const;
  return {
    bookId: 'book-1', tier: 'fast', thinkingReadiness: 'ready', fallbackActive: false, consentRequired: true,
    tasks: [
      proofread,
      { ...choice, task: 'LinguisticAnalysis', thinkingReadiness: 'ready' },
      { ...choice, task: 'LineEdit', thinkingReadiness: 'taskNotEligible' },
      { ...choice, task: 'BookReview', thinkingReadiness: 'taskNotEligible' },
    ],
    ...overrides,
  };
}

const NOT_SET_UP: AiTierReadiness[] = ['routeNotConfigured', 'providerNotRegistered', 'providerCredentialsMissing'];
const URL = '/api/books/book-1/ai-tier';

describe('TierToggleComponent: a task whose tier is fixed', () => {
  let fixture: ComponentFixture<TierToggleComponent>;
  let component: TierToggleComponent;
  let http: HttpTestingController;

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [TierToggleComponent, HttpClientTestingModule] }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(TierToggleComponent);
    component = fixture.componentInstance;
  });

  function open(task: string | null, language: string): void {
    component.bookId = 'book-1';
    component.bookLanguage = language;
    if (task === null) component.scope = 'book';
    else component.task = task;
    component.ngOnChanges({ bookId: new SimpleChange(null, 'book-1', true) });
    fixture.detectChanges();
  }

  function mount(answer: BookAiTierDto, task: string | null = 'Proofread', language = 'he'): void {
    open(task, language);
    http.expectOne(URL).flush(answer);
    fixture.detectChanges();
  }

  const el = (id: string) => (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const sentence = () => (el('tier-toggle-fixed')?.childNodes[0]?.textContent ?? '').trim();
  const writes = () => http.match((r) => r.method !== 'GET');

  function pick(task: string): void {
    const previous = component.task;
    component.task = task;
    component.ngOnChanges({ task: new SimpleChange(previous, task, false) });
    fixture.detectChanges();
  }

  /** WCAG contrast of an `rgb(...)` colour against white. */
  function contrastOnWhite(rgb: string): number {
    const [r, g, b] = rgb.match(/\d+/g)!.slice(0, 3).map((v) => {
      const c = Number(v) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
  }

  it('writes the not-set-up sentence in a colour that reads on white', () => {
    mount(dto(row({ thinkingReadiness: 'providerNotRegistered' })));
    expect(contrastOnWhite(getComputedStyle(el('tier-toggle-fixed')!).color)).toBeGreaterThanOrEqual(4.5);
  });

  for (const [lang, L] of [['he', TIER_TOGGLE_LABELS_HE], ['en', TIER_TOGGLE_LABELS_EN]] as const) {
    describe(`(${lang})`, () => {
      const cells: Array<[string, BookAiTierTaskDto, string]> = [
        ['ready', row(), L['fixedProofreadThinking']],
        ...NOT_SET_UP.map((r): [string, BookAiTierTaskDto, string] =>
          [r, row({ thinkingReadiness: r }), L['fixedProofreadUnavailable']]),
        ['languageAlwaysFast', row({ effectiveTier: 'fast', thinkingReadiness: 'languageAlwaysFast' }), L['fixedProofreadFast']],
      ];
      for (const [name, r, expected] of cells) {
        it(`${name}: the sentence, and nothing to operate`, () => {
          mount(dto(r), 'Proofread', lang);
          expect(sentence()).toBe(expected);
          expect(el('tier-toggle')!.getAttribute('dir')).toBe(lang === 'he' ? 'rtl' : 'ltr');
          for (const id of ['tier-toggle-fast', 'tier-toggle-thinking', 'tier-toggle-info', 'tier-toggle-follow-default',
            'tier-toggle-reason', 'tier-toggle-fallback', 'tier-toggle-consent', 'tier-toggle-save-error']) {
            expect(el(id)).withContext(id).toBeNull();
          }
          expect(fixture.nativeElement.querySelector('[role="radiogroup"]')).toBeNull();
          expect(!!el('tier-toggle-check-again')).toBe(NOT_SET_UP.includes(r.thinkingReadiness));
        });
      }

      it('says nothing about consent, a provider or text leaving the machine, whatever consentRequired says', () => {
        for (const consentRequired of [true, false]) {
          for (const [name, r] of cells) {
            mount(dto(r, { consentRequired }), 'Proofread', lang);
            component.requestThinking();
            fixture.detectChanges();
            expect(fixture.nativeElement.textContent).withContext(name)
              .not.toMatch(/provider|third-party|leaves|agree|ספק|חיצוני|יוצא|מאשר/i);
            expect(component.showConsent).withContext(name).toBeFalse();
          }
        }
        expect(writes().length).toBe(0);
      });

      it('the book default says proofreading does not follow it, and stays a working control', () => {
        mount(dto(row()), null, lang);
        expect(el('tier-toggle-not-proofread')!.textContent!.trim()).toBe(L['bookDefaultNotProofread']);
        expect(el('tier-toggle-thinking')).not.toBeNull();
      });
    });
  }

  it('every handler is inert for a fixed row: no PUT and no DELETE, even with a stored override on it', () => {
    mount(dto(row({ storedTier: 'fast', effectiveTier: 'fast' })));
    component.requestThinking();
    component.confirmThinking();
    component.chooseFast();
    component.followBookDefault();
    expect(writes().length).toBe(0);
    mount(dto(row({ storedTier: 'thinking' })));
    component.chooseFast();
    component.followBookDefault();
    expect(writes().length).toBe(0);
  });

  it('a consent step left open when the task becomes fixed is gone and cannot be confirmed', () => {
    mount(dto(row({ effectiveTier: 'fast', tierFixed: undefined })));
    component.requestThinking();
    fixture.detectChanges();
    expect(el('tier-toggle-consent')).not.toBeNull();

    component.reload();
    http.expectOne(URL).flush(dto(row()));
    fixture.detectChanges();
    expect(el('tier-toggle-consent')).toBeNull();
    component.confirmThinking();
    expect(writes().length).toBe(0);
  });

  it('a write the server answers with 400 taskTierFixed settles on the statement', () => {
    mount(dto(row({ effectiveTier: 'fast', tierFixed: undefined }), { consentRequired: false }));
    component.requestThinking();
    http.expectOne((r) => r.method === 'PUT')
      .flush({ error: 'taskTierFixed', task: 'Proofread' }, { status: 400, statusText: 'Bad Request' });
    http.expectOne(URL).flush(dto(row()));
    fixture.detectChanges();
    expect(sentence()).toBe(TIER_TOGGLE_LABELS_HE['fixedProofreadThinking']);
    expect(el('tier-toggle-save-error')).toBeNull();
    expect(component.saving).toBeFalse();
  });

  it('the other tasks keep their control, consent step included, beside a fixed Proofread', () => {
    mount(dto(row()), 'LinguisticAnalysis');
    el('tier-toggle-thinking')!.click();
    fixture.detectChanges();
    expect(el('tier-toggle-consent')!.textContent).toContain('ספק חיצוני');
    for (const task of ['LineEdit', 'BookReview']) {
      pick(task);
      expect(el('tier-toggle-fast')).withContext(task).not.toBeNull();
      expect(el('tier-toggle-reason')!.textContent!.trim()).toBe(TIER_TOGGLE_LABELS_HE['reasonTaskNotEligible']);
      expect(el('tier-toggle-fixed')).withContext(task).toBeNull();
    }
    pick('Proofread');
    expect(sentence()).toBe(TIER_TOGGLE_LABELS_HE['fixedProofreadThinking']);
  });

  it('an API that does not send the flag keeps the Proofread control and says nothing on the default', () => {
    mount(dto(row({ effectiveTier: 'fast', tierFixed: undefined })));
    expect(el('tier-toggle-fixed')).toBeNull();
    expect(el('tier-toggle-thinking')).not.toBeNull();
    fixture.destroy();
    fixture = TestBed.createComponent(TierToggleComponent);
    component = fixture.componentInstance;
    mount(dto(row({ effectiveTier: 'fast', tierFixed: undefined })), null);
    expect(el('tier-toggle-not-proofread')).toBeNull();
  });

  it('while the read is open, and after it fails, makes no claim about proofreading', () => {
    const answers: Array<BookAiTierDto | null> = [];
    component.tierRead.subscribe((a) => answers.push(a));
    open('Proofread', 'en');
    expect(fixture.nativeElement.textContent.trim()).toBe(TIER_TOGGLE_LABELS_EN['loading']);
    http.expectOne(URL).flush('x', { status: 500, statusText: 'err' });
    fixture.detectChanges();
    expect(el('tier-toggle-fixed')).toBeNull();
    expect(el('tier-toggle-load-error')).not.toBeNull();
    expect(answers).withContext('the host must stop trusting an older answer').toEqual([null]);

    el('tier-toggle-retry')!.click();
    const good = dto(row());
    http.expectOne(URL).flush(good);
    expect(answers).toEqual([null, good]);
  });

  it('"Check again" reads the server again and follows its new answer', () => {
    mount(dto(row({ thinkingReadiness: 'providerCredentialsMissing' })));
    el('tier-toggle-check-again')!.click();
    http.expectOne(URL).flush(dto(row()));
    fixture.detectChanges();
    expect(sentence()).toBe(TIER_TOGGLE_LABELS_HE['fixedProofreadThinking']);
  });

  describe('"Check again" while its read is open', () => {
    const L = TIER_TOGGLE_LABELS_EN;
    const unready = () => dto(row({ thinkingReadiness: 'routeNotConfigured' }));
    const button = () => el('tier-toggle-check-again') as HTMLButtonElement;
    const busy = () => button().getAttribute('aria-busy');
    /** The visible space, in px, between the button and the text that follows it on the same line. */
    const gapAfterButton = (id: string) => {
      fixture.nativeElement.style.cssText = 'display: block; width: 2000px;';
      return el(id)!.getBoundingClientRect().left - button().getBoundingClientRect().right;
    };
    let told: Array<BookAiTierDto | null>;

    beforeEach(() => document.body.appendChild(fixture.nativeElement));
    afterEach(() => (fixture.nativeElement as HTMLElement).remove());

    function press(): HTMLButtonElement {
      mount(unready(), 'Proofread', 'en');
      told = [];
      component.tierRead.subscribe((a) => told.push(a));
      const pressed = button();
      pressed.focus();
      pressed.click();
      fixture.detectChanges();
      return pressed;
    }

    it('keeps the pressed button, its focus and the sentence, says it is busy, and ignores a second press', () => {
      const pressed = press();
      expect(button()).toBe(pressed);
      expect(document.activeElement).toBe(pressed);
      expect(busy()).toBe('true');
      expect(pressed.getAttribute('aria-disabled')).toBe('true');
      expect(sentence()).toBe(L['fixedProofreadUnavailable']);
      expect(el('tier-toggle-live')!.contains(el('tier-toggle-checking'))).toBeTrue();
      expect(gapAfterButton('tier-toggle-checking')).toBeGreaterThan(1);
      const [read] = http.match(URL);
      pressed.click();
      expect(http.match(URL).length).toBe(0);
      expect(read.cancelled).toBeFalse();
    });

    it('the same answer: the same button, still focused, ready to press', () => {
      const pressed = press();
      http.expectOne(URL).flush(unready());
      fixture.detectChanges();
      expect(button()).toBe(pressed);
      expect(document.activeElement).toBe(pressed);
      expect(busy()).toBe('false');
      expect(el('tier-toggle-checking')).toBeNull();
      expect(el('tier-toggle-check-failed')).toBeNull();
    });

    it('ready: the sentence that takes the button\'s place takes the focus', () => {
      press();
      http.expectOne(URL).flush(dto(row()));
      fixture.detectChanges();
      expect(button()).toBeNull();
      expect(sentence()).toBe(L['fixedProofreadThinking']);
      expect(document.activeElement).toBe(el('tier-toggle-live'));
    });

    it('ready, with the focus moved elsewhere meanwhile: the focus is left alone', () => {
      press().blur();
      http.expectOne(URL).flush(dto(row()));
      fixture.detectChanges();
      expect(document.activeElement).toBe(document.body);
    });

    it('a failed read keeps the last known state, says so, and lets the author ask again', () => {
      const pressed = press();
      http.expectOne(URL).flush('x', { status: 500, statusText: 'err' });
      fixture.detectChanges();
      expect(sentence()).toBe(L['fixedProofreadUnavailable']);
      expect(el('tier-toggle-check-failed')!.textContent!.trim()).toBe(L['loadError']);
      expect(gapAfterButton('tier-toggle-check-failed')).toBeGreaterThan(1);
      expect(document.activeElement).toBe(pressed);
      expect(told).withContext('the host keeps the answer it had').toEqual([]);

      pressed.click();
      fixture.detectChanges();
      expect(el('tier-toggle-check-failed')).toBeNull();
      http.expectOne(URL).flush(dto(row()));
      expect(told.length).toBe(1);
    });

    it('a read that never answers is given up, and the button works again', fakeAsync(() => {
      const pressed = press();
      const read = http.expectOne(URL);
      tick(CHECK_AGAIN_BUDGET_MS - 1);
      expect(busy()).toBe('true');
      tick(1);
      expect(read.cancelled).toBeTrue();
      expect(busy()).toBe('false');
      expect(el('tier-toggle-check-failed')).not.toBeNull();
      expect(document.activeElement).toBe(pressed);
      pressed.click();
      http.expectOne(URL).flush(dto(row()));
      expect(sentence()).toBe(L['fixedProofreadThinking']);
    }));

    it('a newer read that answers first settles it; an older answer that comes first only frees the button', () => {
      const tiers = TestBed.inject(AiTierService);
      press();
      const own = http.expectOne(URL);
      tiers.reread('book-1').subscribe();
      const newer = http.expectOne(URL);
      own.flush(dto(row()));
      fixture.detectChanges();
      expect(sentence()).withContext('the superseded answer does not paint').toBe(L['fixedProofreadUnavailable']);
      expect(busy()).toBe('false');
      newer.flush(unready());

      button().click();
      const second = http.expectOne(URL);
      tiers.reread('book-1').subscribe();
      http.expectOne(URL).flush(dto(row()));
      fixture.detectChanges();
      expect(sentence()).toBe(L['fixedProofreadThinking']);
      expect(component.checking).toBeFalse();
      expect(second.cancelled).toBeTrue();
    });

    for (const own of [false, true]) {
      it(`the late answer of an older write${own ? ' of this control' : ''} repaints but does not settle it`, () => {
        mount(unready(), 'LinguisticAnalysis', 'en');
        if (own) component.confirmThinking();
        else TestBed.inject(AiTierService).setBookDefault('book-1', 'fast').subscribe();
        const older = http.expectOne((r) => r.method !== 'GET');
        pick('Proofread');
        button().click();
        const read = http.expectOne(URL);
        const repainted = unready();
        older.flush(repainted);
        fixture.detectChanges();
        expect(component.status).toBe(repainted);
        expect(busy()).toBe('true');
        expect(read.cancelled).toBeFalse();

        read.flush(unready());
        http.expectOne(URL).flush(dto(row()));
        fixture.detectChanges();
        expect(component.checking).toBeFalse();
        expect(sentence()).toBe(L['fixedProofreadThinking']);
      });
    }

    it('an older write of this control that fails starts the check over', () => {
      mount(unready(), 'LinguisticAnalysis', 'en');
      component.confirmThinking();
      const older = http.expectOne((r) => r.method !== 'GET');
      pick('Proofread');
      button().click();
      const read = http.expectOne(URL);
      older.flush(null, { status: 409, statusText: 'Conflict' });
      fixture.detectChanges();
      expect(read.cancelled).toBeTrue();
      expect(busy()).toBe('true');
      http.expectOne(URL).flush('x', { status: 500, statusText: 'err' });
      fixture.detectChanges();
      expect(busy()).toBe('false');
      expect(el('tier-toggle-check-failed')).not.toBeNull();
    });

    for (const [name, change] of [
      ['a book switch', () => { component.bookId = 'book-2'; component.ngOnChanges({ bookId: new SimpleChange('book-1', 'book-2', false) }); }],
      ['a language switch', () => { component.bookLanguage = 'he'; component.ngOnChanges({ bookLanguage: new SimpleChange('en', 'he', false) }); }],
      ['leaving', () => fixture.destroy()],
    ] as Array<[string, () => void]>) {
      it(`${name} drops it`, () => {
        press();
        const read = http.expectOne(URL);
        change();
        expect(read.cancelled).toBeTrue();
        expect(component.checking).toBeFalse();
      });
    }
  });

  it('the status region is there, empty and out of the row\'s flow, before the statement lands in the same node', () => {
    open('Proofread', 'en');
    const region = el('tier-toggle-live')!;
    expect(region.getAttribute('role')).toBe('status');
    expect(region.textContent).toBe('');
    expect(getComputedStyle(region).position).toBe('absolute');
    expect(getComputedStyle(region).display).not.toBe('none');
    http.expectOne(URL).flush(dto(row()));
    fixture.detectChanges();
    expect(el('tier-toggle-live')).toBe(region);
    expect(region.textContent!.trim()).toBe(TIER_TOGGLE_LABELS_EN['fixedProofreadThinking']);
    expect(getComputedStyle(region).position).toBe('static');
  });

  it('does not read an unknown readiness token as "not set up"', () => {
    expect(fixedTierState(row({ thinkingReadiness: 'somethingNew' as AiTierReadiness }))).toBe('thinking');
  });

  it('a fixed task with no sentence of its own shows the tier word, never the proofreading sentence', () => {
    const answer = dto(row());
    answer.tasks[2] = { ...answer.tasks[2], tierFixed: true };
    mount(answer, 'LineEdit');
    expect(sentence()).toBe(TIER_TOGGLE_LABELS_HE['tierFast']);
  });
});
