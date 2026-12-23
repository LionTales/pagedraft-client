/**
 * The entry of a lookup table for a token the server sent, or undefined when the table has none. A plain index
 * would answer a token such as `constructor` with a member every object inherits.
 */
export function ownValue<T>(table: Readonly<Record<string, T>>, key: string | null | undefined): T | undefined {
  return key != null && Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
}
