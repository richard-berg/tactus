import {
  ChoirGeniusConfig,
  ChoirGeniusCredentials,
  ChoirGeniusRecords,
} from '@tactus/domain';
import type { Connector, ConnectorContext } from '../../framework/connector.ts';
import { ImportError } from '../../framework/import-error.ts';
import type { SnapshotWriter } from '../../framework/snapshot.ts';
import {
  parseAccountPage,
  parseProfile,
  withProfile,
  type ParsedAccount,
} from './parser.ts';
import {
  withChoirGeniusSession,
  type ChoirGeniusSession,
  type ChoirGeniusSessionContext,
} from './session.ts';

import { fetchSchedule } from './schedule.ts';
import { defineConnector } from '../../framework/registry.ts';
import {
  parseVocabularyIndex,
  parseCatalog,
  buildCatalogRecords,
} from './parser.ts';
const ACCOUNT = 'choirgenius.account';
const PAGE_SIZE = 100;
const MAX_PAGES = 200;

const records = ChoirGeniusRecords;

type Context = ConnectorContext<ChoirGeniusConfig, ChoirGeniusCredentials>;

type AccountContext = ChoirGeniusSessionContext & Pick<Context, 'progress'>;

type Writer = SnapshotWriter<typeof records>;

function checkSignal(signal: AbortSignal): void {
  if (signal.aborted) throw new ImportError('cancelled');
}

function invalidPage(
  path: 'draw' | 'recordsFiltered' | 'data' | 'data.uid' | 'pagination',
): ImportError {
  return Object.assign(new ImportError('unexpected_response'), {
    kind: ACCOUNT,
    path,
  });
}

function accountFields(draw: number, start: number): URLSearchParams {
  return new URLSearchParams({
    class: 'AccountAccessTable',
    'search[value]': 'status="@any"',
    'search[regex]': 'false',
    draw: String(draw),
    start: String(start),
    length: String(PAGE_SIZE),
  });
}

// The supplied session sanitizes every exception crossing its callback,
// including parser errors with safe kind/path metadata. Return trusted
// parser failures as values and throw them after the session closes.
// Transport and writer exceptions still pass through session sanitization.
function parsed<T>(read: () => T): T | ImportError {
  try {
    return read();
  } catch (error) {
    if (error instanceof ImportError) return error;
    return new ImportError('unexpected_response');
  }
}

async function scanAccounts(
  ctx: AccountContext,
  session: ChoirGeniusSession,
): Promise<ParsedAccount[] | ImportError> {
  let accounts: ParsedAccount[] = [];
  const seen = new Set<string>();

  let total: number | undefined;
  let restarted = false;

  // Bound the whole run, including discarded pages from a restart.
  for (let draw = 1; draw <= MAX_PAGES; draw += 1) {
    checkSignal(ctx.signal);

    const start = accounts.length;
    const body = await session.accounts(accountFields(draw, start));

    checkSignal(ctx.signal);

    const page = parsed(() => parseAccountPage(body, total));
    if (page instanceof ImportError) return page;

    if (page.draw !== draw) return invalidPage('draw');

    if (total !== undefined && page.recordsFiltered !== total) {
      if (restarted) return invalidPage('recordsFiltered');

      restarted = true;
      accounts = [];
      seen.clear();
      total = undefined;
      continue;
    }

    total = page.recordsFiltered;

    if (total > MAX_PAGES * PAGE_SIZE) {
      return invalidPage('pagination');
    }

    if (start + page.accounts.length > total) {
      return invalidPage('data');
    }

    if (page.accounts.length === 0 && start < total) {
      return invalidPage('data');
    }

    for (const account of page.accounts) {
      const id = account.record.accountId;

      if (seen.has(id)) return invalidPage('data.uid');

      seen.add(id);
      accounts.push(account);
    }

    ctx.progress({
      phase: 'cg.accounts',
      done: accounts.length,
      total,
    });

    checkSignal(ctx.signal);

    if (accounts.length === total) return accounts;
  }

  return invalidPage('pagination');
}

async function check(ctx: ChoirGeniusSessionContext): Promise<void> {
  await withChoirGeniusSession(ctx, () => Promise.resolve());
}

export function fetchAccounts(ctx: AccountContext, out: Writer): Promise<void> {
  return fetchSource(ctx, out, false);
}

export function fetchChoirGenius(
  ctx: AccountContext,
  out: Writer,
): Promise<void> {
  return fetchSource(ctx, out, true);
}

async function fetchSource(
  ctx: AccountContext,
  out: Writer,
  includeSchedule: boolean,
): Promise<void> {
  const failure = await withChoirGeniusSession(
    ctx,
    async (session): Promise<ImportError | undefined> => {
      // SnapshotWriter cannot rewind. Complete the potentially restartable
      // scan before reading profiles or writing any records.
      const accounts = await scanAccounts(ctx, session);
      if (accounts instanceof ImportError) return accounts;

      const index = await session.vocabulary();
      const names = parsed(() => parseVocabularyIndex(index));
      if (names instanceof ImportError) return names;
      const label = await session.vocabulary('label');
      const subgroup = await session.vocabulary('subgroup');
      const voice = await session.vocabulary('voice_part');
      const catalog = parsed(() =>
        buildCatalogRecords(
          {
            label: parseCatalog('label', label),
            subgroup: parseCatalog('subgroup', subgroup),
            voice_part: parseCatalog('voice_part', voice),
          },
          accounts,
        ),
      );
      if (catalog instanceof ImportError) return catalog;
      if (catalog.issues.length)
        ctx.progress({
          phase: 'cg.catalog.issues',
          done: catalog.issues.length,
        });
      let incomplete = 0;
      for (const entry of catalog.entries) {
        checkSignal(ctx.signal);
        await out.write(entry.kind, entry.record);
      }
      for (const account of accounts) {
        checkSignal(ctx.signal);

        const body = await session.profile(account.record.accountId);

        checkSignal(ctx.signal);

        const record = parsed(() => {
          const profile = parseProfile(body);
          if (profile.incompleteBirthday) incomplete++;
          return withProfile(account.record, profile);
        });

        if (record instanceof ImportError) return record;

        await out.write(ACCOUNT, record);
      }

      if (incomplete)
        ctx.progress({ phase: 'cg.birthday.incomplete', done: incomplete });
      if (includeSchedule) {
        return fetchSchedule(
          ctx,
          session,
          accounts.map(({ record }) => record),
          out,
        );
      }
      return undefined;
    },
  );

  if (failure !== undefined) throw failure;
}

export const choirGeniusConnector = defineConnector({
  kind: 'choirgenius',
  configSchema: ChoirGeniusConfig,
  credentialsSchema: ChoirGeniusCredentials,
  records,
  check,
  fetch: fetchChoirGenius,
} satisfies Connector<
  ChoirGeniusConfig,
  ChoirGeniusCredentials,
  typeof records
>);
