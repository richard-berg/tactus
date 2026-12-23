// Test-only helpers. Never built or exported.

/** JSON with object keys sorted, so two values compare byte for byte (Temporal values as strings). */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return v;
    const proto: unknown = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return v;
    return Object.fromEntries(
      Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)),
    );
  });
}

export const at = <T>(rows: readonly T[], index = 0): T => {
  const row = rows[index];
  if (row === undefined) throw new Error('no such row');
  return row;
};

export function byId<T extends { id: string }>(
  rows: readonly T[],
  id: string,
): T {
  const row = rows.find((r) => r.id === id);
  if (row === undefined) throw new Error('no row with that id');
  return row;
}
