/**
 * The invariants every he/en string table holds, checked once over every table in `TABLES`.
 *
 * Every he/en map a module in `SCANNED_MODULES` exports (an `_HE` / `_EN` string record, or the `he` and
 * `en` of a `{ he, en }` pair of them) must be a row's map, and every row's maps must be among them, so a
 * new table in a scanned module fails here until it has a row. A table in a module not scanned is not
 * seen: a module that starts exporting one is added to `SCANNED_MODULES`. A table's own spec keeps only
 * what is particular to it (its wording, its accessor, what it renders). Each check collects its
 * offenders across every table, so a failure names the table, the language where it applies
 * (`TABLE.lang.key`), and the key.
 */
import { CHAT_STRINGS_EN, CHAT_STRINGS_HE, GUIDE_TITLES_EN, GUIDE_TITLES_HE } from './chat-strings';
import { DOCK_STRINGS_EN, DOCK_STRINGS_HE } from './dock-strings';
import { FEEDBACK_STRINGS_EN, FEEDBACK_STRINGS_HE } from './feedback-strings';
import { GUIDES_STRINGS_EN, GUIDES_STRINGS_HE } from './guides-strings';
import { HISTORY_STRINGS_EN, HISTORY_STRINGS_HE } from './history-strings';
import { PROOFREAD_STRINGS_EN, PROOFREAD_STRINGS_HE } from './proofread-strings';
import { RUN_STRINGS_EN, RUN_STRINGS_HE } from './run-strings';
import { SHOW_POINTER_STRINGS_EN, SHOW_POINTER_STRINGS_HE } from './show-pointer-strings';
import { ANALYSIS_TYPE_LABELS } from '../models/analysis';
import { DASHBOARD_LABELS_EN, DASHBOARD_LABELS_HE } from '../../features/book-dashboard/book-dashboard.component';
import {
  CHARACTER_REGISTER_LABELS_EN,
  CHARACTER_REGISTER_LABELS_HE,
} from '../../features/book-dashboard/character-register.component';
import {
  ORIENTATION_STRINGS_EN,
  ORIENTATION_STRINGS_HE,
} from '../../features/book-dashboard/first-run-orientation.component';
import { LABELS_EN, LABELS_HE } from '../../shared/activity-center/activity-center.component';
import {
  RUN_DIALOG_LABELS_EN,
  RUN_DIALOG_LABELS_HE,
} from '../../shared/analysis-run-dialog/analysis-run-dialog.component';
import { TIER_TOGGLE_LABELS_EN, TIER_TOGGLE_LABELS_HE } from '../../shared/tier-toggle/tier-toggle.component';
import * as chatStrings from './chat-strings';
import * as dockStrings from './dock-strings';
import * as feedbackStrings from './feedback-strings';
import * as guidesStrings from './guides-strings';
import * as historyStrings from './history-strings';
import * as proofreadStrings from './proofread-strings';
import * as runStrings from './run-strings';
import * as showPointerStrings from './show-pointer-strings';
import * as analysis from '../models/analysis';
import * as bookDashboard from '../../features/book-dashboard/book-dashboard.component';
import * as characterRegister from '../../features/book-dashboard/character-register.component';
import * as firstRunOrientation from '../../features/book-dashboard/first-run-orientation.component';
import * as activityCenter from '../../shared/activity-center/activity-center.component';
import * as analysisRunDialog from '../../shared/analysis-run-dialog/analysis-run-dialog.component';
import * as tierToggle from '../../shared/tier-toggle/tier-toggle.component';

interface StringTable {
  name: string;
  he: Record<string, string>;
  en: Record<string, string>;
  /** Fewest keys the Hebrew map may hold, so an emptied pair of maps cannot pass every check. */
  minKeys: number;
  /** Latin text the Hebrew map keeps on purpose: a file-format name, or the product name wherever a string names it. */
  latinAllowed?: RegExp;
}

const TABLES: StringTable[] = [
  { name: 'CHAT_STRINGS', he: CHAT_STRINGS_HE, en: CHAT_STRINGS_EN, minKeys: 1 },
  // A guide title quotes its guide's H1 verbatim, so the allowance is the Latin the shipped H1s carry; a
  // new guide whose H1 carries other Latin extends the allowance rather than paraphrasing the title.
  { name: 'GUIDE_TITLES', he: GUIDE_TITLES_HE, en: GUIDE_TITLES_EN, minKeys: 1, latinAllowed: /PageDraft/g },
  { name: 'DOCK_STRINGS', he: DOCK_STRINGS_HE, en: DOCK_STRINGS_EN, minKeys: 1 },
  { name: 'FEEDBACK_STRINGS', he: FEEDBACK_STRINGS_HE, en: FEEDBACK_STRINGS_EN, minKeys: 41 },
  { name: 'GUIDES_STRINGS', he: GUIDES_STRINGS_HE, en: GUIDES_STRINGS_EN, minKeys: 11 },
  { name: 'HISTORY_STRINGS', he: HISTORY_STRINGS_HE, en: HISTORY_STRINGS_EN, minKeys: 21 },
  { name: 'PROOFREAD_STRINGS', he: PROOFREAD_STRINGS_HE, en: PROOFREAD_STRINGS_EN, minKeys: 1, latinAllowed: /DOCX/g },
  { name: 'RUN_STRINGS', he: RUN_STRINGS_HE, en: RUN_STRINGS_EN, minKeys: 1 },
  {
    name: 'SHOW_POINTER_STRINGS',
    he: SHOW_POINTER_STRINGS_HE,
    en: SHOW_POINTER_STRINGS_EN,
    minKeys: 5,
    latinAllowed: /PageDraft/g,
  },
  { name: 'DASHBOARD_LABELS', he: DASHBOARD_LABELS_HE, en: DASHBOARD_LABELS_EN, minKeys: 1 },
  {
    name: 'CHARACTER_REGISTER_LABELS',
    he: CHARACTER_REGISTER_LABELS_HE,
    en: CHARACTER_REGISTER_LABELS_EN,
    minKeys: 1,
  },
  { name: 'ORIENTATION_STRINGS', he: ORIENTATION_STRINGS_HE, en: ORIENTATION_STRINGS_EN, minKeys: 1 },
  { name: 'ACTIVITY_CENTER_LABELS', he: LABELS_HE, en: LABELS_EN, minKeys: 1 },
  { name: 'RUN_DIALOG_LABELS', he: RUN_DIALOG_LABELS_HE, en: RUN_DIALOG_LABELS_EN, minKeys: 1 },
  { name: 'TIER_TOGGLE_LABELS', he: TIER_TOGGLE_LABELS_HE, en: TIER_TOGGLE_LABELS_EN, minKeys: 1 },
  { name: 'ANALYSIS_TYPE_LABELS', he: ANALYSIS_TYPE_LABELS.he, en: ANALYSIS_TYPE_LABELS.en, minKeys: 1 },
];

/**
 * The modules whose exports the completeness checks read, keyed by path under `src/app/`. The Karma
 * builder disables `require.context` and compiles only what a spec imports, so a module cannot be found
 * by walking the tree; this list is the reach of the scan.
 */
const SCANNED_MODULES: Record<string, object> = {
  'core/i18n/chat-strings': chatStrings,
  'core/i18n/dock-strings': dockStrings,
  'core/i18n/feedback-strings': feedbackStrings,
  'core/i18n/guides-strings': guidesStrings,
  'core/i18n/history-strings': historyStrings,
  'core/i18n/proofread-strings': proofreadStrings,
  'core/i18n/run-strings': runStrings,
  'core/i18n/show-pointer-strings': showPointerStrings,
  'core/models/analysis': analysis,
  'features/book-dashboard/book-dashboard.component': bookDashboard,
  'features/book-dashboard/character-register.component': characterRegister,
  'features/book-dashboard/first-run-orientation.component': firstRunOrientation,
  'shared/activity-center/activity-center.component': activityCenter,
  'shared/analysis-run-dialog/analysis-run-dialog.component': analysisRunDialog,
  'shared/tier-toggle/tier-toggle.component': tierToggle,
};

function isStringRecord(value: unknown): value is Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const values = Object.values(value);
  return values.length > 0 && values.every(v => typeof v === 'string');
}

/** Every he/en map the scanned modules export, named `path: EXPORT` or `path: EXPORT.lang`. */
function exportedMaps(): { name: string; map: Record<string, string> }[] {
  const maps: { name: string; map: Record<string, string> }[] = [];
  for (const [path, mod] of Object.entries(SCANNED_MODULES)) {
    for (const [name, value] of Object.entries(mod)) {
      if (/_(HE|EN)$/.test(name) && isStringRecord(value)) {
        maps.push({ name: `${path}: ${name}`, map: value });
      } else if (typeof value === 'object' && value !== null) {
        const pair = value as Record<string, unknown>;
        if (isStringRecord(pair['he']) && isStringRecord(pair['en'])) {
          maps.push({ name: `${path}: ${name}.he`, map: pair['he'] }, { name: `${path}: ${name}.en`, map: pair['en'] });
        }
      }
    }
  }
  return maps;
}

const HEBREW = /[֐-׿]/;

function placeholders(s: string): string {
  return (s.match(/\{\w+\}/g) ?? []).sort().join();
}

/** Every `TABLE.lang.key` whose value fails `bad`, over the keys both maps share. */
function offenders(bad: (value: string, lang: 'he' | 'en', table: StringTable, key: string) => boolean): string[] {
  const found: string[] = [];
  for (const table of TABLES) {
    for (const key of Object.keys(table.he).filter(k => k in table.en)) {
      if (bad(table.he[key], 'he', table, key)) found.push(`${table.name}.he.${key}`);
      if (bad(table.en[key], 'en', table, key)) found.push(`${table.name}.en.${key}`);
    }
  }
  return found;
}

describe('he/en string tables', () => {
  it('every he/en map a scanned module exports is the map of a row', () => {
    const rowless = exportedMaps()
      .filter(m => !TABLES.some(t => t.he === m.map || t.en === m.map))
      .map(m => m.name);
    expect(rowless)
      .withContext('a table with no row in TABLES skips every check in this file')
      .toEqual([]);
  });

  it('the scan reaches both maps of every row', () => {
    const maps = exportedMaps().map(m => m.map);
    const unreached = TABLES.flatMap(t => [
      ...(maps.includes(t.he) ? [] : [`${t.name}.he`]),
      ...(maps.includes(t.en) ? [] : [`${t.name}.en`]),
    ]);
    expect(unreached)
      .withContext('a row whose module is not in SCANNED_MODULES leaves that module unscanned')
      .toEqual([]);
  });

  it('each table holds at least its floor of keys', () => {
    const short = TABLES.filter(t => Object.keys(t.he).length < t.minKeys)
      .map(t => `${t.name}: ${Object.keys(t.he).length} < ${t.minKeys}`);
    expect(short).toEqual([]);
  });

  it('both maps of a table carry the same key set', () => {
    const unmatched: string[] = [];
    for (const table of TABLES) {
      const he = Object.keys(table.he);
      const en = Object.keys(table.en);
      he.filter(k => !en.includes(k)).forEach(k => unmatched.push(`${table.name}: ${k} has no English value`));
      en.filter(k => !he.includes(k)).forEach(k => unmatched.push(`${table.name}: ${k} has no Hebrew value`));
    }
    expect(unmatched).toEqual([]);
  });

  it('no value is blank', () => {
    expect(offenders(v => !v.trim())).toEqual([]);
  });

  it('no value carries an em-dash or an en-dash', () => {
    expect(offenders(v => /[–—]/.test(v)))
      .withContext('user-facing text carries neither the em-dash nor the en-dash')
      .toEqual([]);
  });

  it('a Hebrew value carries the same placeholders as its English twin', () => {
    expect(offenders((v, lang, t, key) => lang === 'he' && placeholders(v) !== placeholders(t.en[key])))
      .withContext('a placeholder in one language only renders a hole in the other')
      .toEqual([]);
  });

  it('the placeholder check reads the placeholders a table really carries', () => {
    expect(placeholders(CHARACTER_REGISTER_LABELS_HE.coverageCounts)).toBe('{covered},{total}');
  });

  it('a Hebrew value is Hebrew: it has Hebrew letters and no Latin ones outside placeholders and allowed names', () => {
    const untranslated = offenders((v, lang, t) => {
      if (lang !== 'he') return false;
      const bare = v.replace(/\{\w+\}/g, '').replace(t.latinAllowed ?? /$^/g, '');
      return /[A-Za-z]/.test(bare) || !HEBREW.test(v);
    });
    expect(untranslated).toEqual([]);
  });

  it('an English value has no Hebrew letters', () => {
    expect(offenders((v, lang) => lang === 'en' && HEBREW.test(v))).toEqual([]);
  });

  it('no key holds the same text in both languages', () => {
    const same: string[] = [];
    for (const table of TABLES) {
      for (const key of Object.keys(table.he)) {
        if (table.he[key] === table.en[key]) same.push(`${table.name}.${key}`);
      }
    }
    expect(same).toEqual([]);
  });
});
