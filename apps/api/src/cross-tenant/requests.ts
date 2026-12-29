import type { schema } from '@tactus/db';

export type IdSource<K extends string> = (table: K) => string;

export type RequestBuilder<K extends string = string> = (ids: IdSource<K>) => {
  body?: unknown;
  query?: Record<string, string>;
};

export const importSourceBody = {
  connector: 'choirgenius',
  label: 'Synthetic source',
  config: {
    baseUrl: 'https://example.choirgenius.com',
    historyFrom: '2026-01-01',
  },
} as const;

export const REQUEST_BUILDERS: Readonly<
  Record<string, RequestBuilder<keyof typeof schema>>
> = {
  listPeople: () => ({ query: { limit: '5' } }),
  putImportProfile: () => ({ body: { preset: 'generic' } }),
  createImportSource: () => ({ body: importSourceBody }),
  updateImportSource: () => ({ body: { label: 'Edited synthetic source' } }),
  putImportSourceCredentials: () => ({
    body: { username: 'synthetic', password: 'synthetic-password' },
  }),
  startImportRun: () => ({ body: { mode: 'initial', autoCommit: false } }),
  listImportRuns: (id) => ({ query: { cursor: id('importRun') } }),
  listImportReviewItems: (id) => ({
    query: { cursor: id('importReviewItem') },
  }),
  recordImportDecisions: (id) => ({
    body: {
      decisions: [
        {
          reviewItemId: id('importReviewItem'),
          value: { kind: 'identity.unmatched', value: 'skip' },
        },
      ],
    },
  }),
  resetImportDecisions: (id) => ({
    body: { reviewItemIds: [id('importReviewItem')] },
  }),
  addMailAllowlistEntry: () => ({
    body: { address: 'cross-tenant@example.test' },
  }),
};
