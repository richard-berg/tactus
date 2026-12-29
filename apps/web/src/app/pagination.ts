type Page<T> = { items: T[]; nextCursor: string | null; asOf: string };

/** Follow the API's UUID cursors before sorting a list in display order. */
export async function allPages<T>(
  get: (params: { cursor?: string }) => Promise<Page<T>>,
) {
  const first = await get({});
  const items = [...first.items];
  let cursor = first.nextCursor;
  while (cursor) {
    const page = await get({ cursor });
    items.push(...page.items);
    cursor = page.nextCursor;
  }
  return { items, asOf: first.asOf };
}
