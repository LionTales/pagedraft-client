/** The `code` of the 409 the API answers when a proofread cannot run because its tier is not set up. */
const PROOFREAD_UNAVAILABLE = 'proofreadUnavailable';

/**
 * The server's own sentence for a refused proofread, or null for any other failure. The sentence is written for
 * the author in the run's language, so a surface shows it as it is. A refusal means nothing was started.
 */
export function proofreadRefusalOf(err: unknown): string | null {
  const e = err as { status?: unknown; error?: { code?: unknown; error?: unknown } | null } | null | undefined;
  if (e?.status !== 409 || e.error?.code !== PROOFREAD_UNAVAILABLE) return null;
  const sentence = e.error.error;
  return typeof sentence === 'string' && sentence.trim() ? sentence : null;
}
