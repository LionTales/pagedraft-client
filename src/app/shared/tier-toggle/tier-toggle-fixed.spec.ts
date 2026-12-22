/**
 * A task whose tier nobody chooses (`tierFixed` on its ai-tier row) renders one sentence instead of a control and
 * never writes. The rows below are the ones the server sends for a Proofread, ready, not ready and English.
 */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SimpleChange } from '@angular/core';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import {
  TIER_TOGGLE_LABELS_EN, TIER_TOGGLE_LABELS_HE, TierToggleComponent,
} from './tier-toggle.component';
import { AiTierReadiness, BookAiTierDto, BookAiTierTaskDto } from '../../core/models/book';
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
