import { normalizeHebrewKtivMode } from './book';

describe('normalizeHebrewKtivMode', () => {
  it('keeps both valid modes', () => {
    expect(normalizeHebrewKtivMode('academy-male')).toBe('academy-male');
    expect(normalizeHebrewKtivMode('as-written')).toBe('as-written');
  });

  it('reads null, undefined and an unknown string as null', () => {
    expect(normalizeHebrewKtivMode(null)).toBeNull();
    expect(normalizeHebrewKtivMode(undefined)).toBeNull();
    expect(normalizeHebrewKtivMode('full')).toBeNull();
    expect(normalizeHebrewKtivMode('')).toBeNull();
  });
});
