import type { schema } from '@tactus/db';

export type IdSource<K extends string> = (table: K) => string;

export type RequestBuilder<K extends string = string> = (ids: IdSource<K>) => {
  body?: unknown;
  query?: Record<string, string>;
};

export const REQUEST_BUILDERS: Readonly<
  Record<string, RequestBuilder<keyof typeof schema>>
> = {
  listPeople: () => ({ query: { limit: '5' } }),
  addMailAllowlistEntry: () => ({
    body: { address: 'cross-tenant@example.test' },
  }),
};
