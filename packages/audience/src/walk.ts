/** Iterative traversal also counts time and range nodes toward the expansion budget. */
export function* kindNodes(input: object): Generator<Record<string, unknown>> {
  const pending: unknown[] = [input];
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== 'object') continue;
    if (Array.isArray(value)) {
      for (const child of value as unknown[]) pending.push(child);
    } else {
      const record = value as Record<string, unknown>;
      if (typeof record.kind === 'string') yield record;
      pending.push(...Object.values(record));
    }
  }
}
