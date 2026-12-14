/**
 * The dock-strings accessors. The invariants every string table holds are in `string-tables.spec.ts`;
 * the rendered-DOM counterpart (which tab is named what, and that the count really reaches the
 * launcher) lives in `shared/app-dock/app-dock.component.spec.ts`.
 */
import { DOCK_STRINGS_EN, DOCK_STRINGS_HE, dockString, launcherAriaLabel } from './dock-strings';

describe('dock-strings (chatbot phase A.1)', () => {
  describe('dockString', () => {
    it('resolves from the requested language map', () => {
      expect(dockString('he', 'close')).toBe(DOCK_STRINGS_HE['close']);
      expect(dockString('en', 'close')).toBe('Close');
    });
  });

  describe('launcherAriaLabel', () => {
    it('names the surface when nothing is running', () => {
      expect(launcherAriaLabel('he', 0)).toBe(DOCK_STRINGS_HE['launcher']);
      expect(launcherAriaLabel('en', 0)).toBe(DOCK_STRINGS_EN['launcher']);
    });

    it('uses the SINGULAR form for exactly one active job, composed with the launcher name, in both languages', () => {
      expect(launcherAriaLabel('he', 1)).toBe(`${DOCK_STRINGS_HE['launcher']}, 1 משימה פעילה`);
      expect(launcherAriaLabel('he', 1)).not.toContain('משימות');
      expect(launcherAriaLabel('en', 1)).toBe(`${DOCK_STRINGS_EN['launcher']}, 1 active task`);
    });

    it('uses the plural form for more than one, composed with the launcher name', () => {
      expect(launcherAriaLabel('he', 3)).toBe(`${DOCK_STRINGS_HE['launcher']}, 3 משימות פעילות`);
      expect(launcherAriaLabel('en', 3)).toBe(`${DOCK_STRINGS_EN['launcher']}, 3 active tasks`);
    });

    it('keeps the affordance name present so the launcher is never announced as ONLY a count', () => {
      expect(launcherAriaLabel('he', 1)).toContain(DOCK_STRINGS_HE['launcher']);
      expect(launcherAriaLabel('he', 3)).toContain(DOCK_STRINGS_HE['launcher']);
      expect(launcherAriaLabel('en', 1)).toContain(DOCK_STRINGS_EN['launcher']);
      expect(launcherAriaLabel('en', 3)).toContain(DOCK_STRINGS_EN['launcher']);
    });
  });
});
