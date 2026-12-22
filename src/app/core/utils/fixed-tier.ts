import { AiTierReadiness, BookAiTierDto, BookAiTierTaskDto } from '../models/book';
import { resolveAiTaskKey } from './ai-task-key';

/**
 * What the server says about a task whose tier nobody chooses (`tierFixed` on its ai-tier row).
 *  - 'thinking' / 'fast': the tier it always runs on;
 *  - 'unavailable': it is fixed to thinking and that tier is not set up, so the server refuses the run.
 */
export type FixedTierState = 'thinking' | 'fast' | 'unavailable';

/** The readiness tokens that mean "this server's thinking route is not set up". */
const NOT_SET_UP: ReadonlySet<AiTierReadiness> = new Set<AiTierReadiness>([
  'routeNotConfigured',
  'providerNotRegistered',
  'providerCredentialsMissing',
]);

/**
 * Null for a task the author chooses the tier of. The flag alone decides, never the task's name: an API that
 * does not send `tierFixed` still stores and honours a choice for every task, so its rows keep their control.
 * A readiness token this client does not know is not read as "not set up"; the server's refusal still covers it.
 */
export function fixedTierState(row: BookAiTierTaskDto | null | undefined): FixedTierState | null {
  if (!row || row.tierFixed !== true) return null;
  if (row.effectiveTier !== 'thinking') return 'fast';
  return NOT_SET_UP.has(row.thinkingReadiness) ? 'unavailable' : 'thinking';
}

/**
 * What a tier answer read AFTER a refused proofread makes of the refusal: 'stands' = still not set up; 'over' =
 * proofreading can run now, so the refusal must not stay on screen; null = the answer does not say (no fixed row,
 * or a readiness token this client does not know), so the server's sentence is kept.
 */
export function refusalAfter(dto: BookAiTierDto | null): 'stands' | 'over' | null {
  const row = tierRowFor(dto, 'Proofread');
  const state = fixedTierState(row);
  if (state === 'unavailable') return 'stands';
  return state === 'fast' || (state === 'thinking' && row?.thinkingReadiness === 'ready') ? 'over' : null;
}

/** The ai-tier row an analysis type (or a task name) runs under, or null when the answer has none. */
export function tierRowFor(dto: BookAiTierDto | null, type: string | null): BookAiTierTaskDto | null {
  const key = resolveAiTaskKey(type);
  return key ? (dto?.tasks ?? []).find((t) => t.task === key) ?? null : null;
}
