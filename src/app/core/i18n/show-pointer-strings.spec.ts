import {
  SHOW_POINTER_STRINGS_EN,
  SHOW_POINTER_STRINGS_HE,
  ShowPointerStringKey,
  showPointerString,
} from './show-pointer-strings';

/**
 * The strings of the "ask Show about your book" pointer.
 *
 * The pointer stands at two addresses (the book dashboard and the chapter analysis panel) and both read
 * from this one file. The invariants every string table holds are in `string-tables.spec.ts`; this file
 * pins the property the pointer exists for, that both languages name the assistant so an author can find
 * it again tomorrow, and the accessor.
 */
describe('the Show pointer strings (w7)', () => {
  /** Derived from the Hebrew map rather than restated, so a new key cannot skip these checks. */
  const KEYS = Object.keys(SHOW_POINTER_STRINGS_HE) as ShowPointerStringKey[];

  it('sweeps a non-empty key set, so nothing below can pass vacuously', () => {
    expect(KEYS.length).toBeGreaterThanOrEqual(5);
  });

  it('names the assistant in both languages, which is the point of pointing at it', () => {
    // A pointer that says "ask the assistant" teaches nothing findable; the NAME is what the author
    // has to carry away, and it is the same name the dock's tab and Show's own greeting use.
    expect(SHOW_POINTER_STRINGS_HE.title).toContain('שואו');
    expect(SHOW_POINTER_STRINGS_EN.title).toContain('Show');
    expect(SHOW_POINTER_STRINGS_HE.open).toContain('שואו');
    expect(SHOW_POINTER_STRINGS_EN.open).toContain('Show');
  });

  it('resolves each key in the requested language', () => {
    for (const key of KEYS) {
      expect(showPointerString('he', key)).toBe(SHOW_POINTER_STRINGS_HE[key]);
      expect(showPointerString('en', key)).toBe(SHOW_POINTER_STRINGS_EN[key]);
    }
  });
});
