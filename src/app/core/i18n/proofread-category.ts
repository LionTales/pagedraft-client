import { RunStringKey, runString } from './run-strings';

/**
 * The label of every Category a Proofread suggestion can carry: the API's `HebrewRuleRegistry` rule ids and
 * edit-class codes, the two vocabularies of one Category field. Must hold every id and code that registry
 * lists. The class code `ktiv` is any vav/yod spelling change, so it takes the neutral spelling label;
 * `ktiv-male` is the Academy full-spelling rule. A code missing here shows no chip on a Proofread card.
 */
const PROOFREAD_CATEGORY_KEYS: Readonly<Record<string, RunStringKey>> = {
  'ktiv-male': 'categoryKtiv',
  'ktiv-consistency': 'categoryKtivConsistency',
  'shape-final-letter': 'categoryOrt',
  'niqqud-preserve': 'categoryNiqqud',
  'maqaf-preserve': 'categoryMaqaf',
  'maqaf-typographic': 'categoryMaqaf',
  niqqud: 'categoryNiqqud',
  maqaf: 'categoryMaqaf',
  quote: 'categoryQuote',
  ktiv: 'categorySpelling',
  spc: 'categorySpc',
  pun: 'categoryPun',
  dup: 'categoryDup',
  ort: 'categoryOrt',
  rewrite: 'categoryRewrite',
  word: 'categoryWord'
};

/** The code when it is a registered edit class or rule id, else null. Free text never passes. */
export function knownProofreadCode(code: string | null | undefined): string | null {
  const key = (code ?? '').toLowerCase();
  return Object.prototype.hasOwnProperty.call(PROOFREAD_CATEGORY_KEYS, key) ? key : null;
}

/** A registered edit class or rule id in words, or null for any other text. */
export function proofreadCategoryLabel(lang: 'he' | 'en', code: string | null | undefined): string | null {
  const key = knownProofreadCode(code);
  return key ? runString(lang, PROOFREAD_CATEGORY_KEYS[key]) : null;
}
