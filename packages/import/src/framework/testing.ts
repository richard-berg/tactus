import {
  CommandRejected,
  createOrgPerson,
  grantRole,
  updateOrgPerson,
} from '@tactus/commands';
import { uuidv7 } from '@tactus/db';
import type { ExternalKey } from '@tactus/domain';
import { SYNTHETIC_ACTOR, syntheticParent } from '@tactus/test-db/fixtures';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { ImportError } from './import-error.ts';
import { subjectKey } from './canonical.ts';
import type { Connector } from './connector.ts';
import { defineStage, defineWriter } from './registry.ts';
import type { PlannedWrite } from './stage.ts';

const records = {
  'fake.person': z.strictObject({
    id: z.string().min(1),
    name: z.string(),
    email: z.email(),
  }),
  'fake.thing': z.strictObject({
    id: z.string().min(1),
    label: z.string(),
  }),
};

const configSchema = z.strictObject({
  people: z.array(records['fake.person']),
  things: z.array(records['fake.thing']),
});

const credentialsSchema = z.strictObject({});

export type FakeConfig = z.output<typeof configSchema>;

type FakeConnector = Omit<
  Connector<FakeConfig, z.output<typeof credentialsSchema>, typeof records>,
  'kind'
> & { kind: 'fake' };

// The synthetic namespace never enters the production connector registry.
export const fakeConnector: FakeConnector = {
  kind: 'fake',
  configSchema,
  credentialsSchema,
  records,

  check(ctx) {
    ctx.signal.throwIfAborted();
    return Promise.resolve();
  },

  async fetch(ctx, out) {
    for (const person of ctx.config.people) {
      ctx.signal.throwIfAborted();
      await out.write('fake.person', person);
    }

    for (const thing of ctx.config.things) {
      ctx.signal.throwIfAborted();
      await out.write('fake.thing', thing);
    }

    ctx.progress({
      phase: 'fetching',
      done: ctx.config.people.length + ctx.config.things.length,
    });
  },
};

export const fakeIdentity = {
  kind: 'fake.identity',
  proposal: z.strictObject({
    name: z.string(),
    email: z.email(),
  }),
  value: z.boolean(),
};

export const fakeClassification = {
  kind: 'fake.classification',
  proposal: z.strictObject({ label: z.string() }),
  value: z.boolean(),
};

const parentInput = z.strictObject({
  label: z.string().min(1),
});

/**
 * Seed synthetic_person with SYNTHETIC_ACTOR before committing.
 * Only directory labels enter synthetic_parent.
 */
export const fakeWriter = defineWriter<z.output<typeof parentInput>>({
  op: 'fake.parent',
  entityType: 'synthetic_parent',
  input: parentInput,

  async write(tx, ctx, { existingId, input }) {
    const { orgId } = ctx;

    if (orgId === null) {
      throw new CommandRejected('commit_conflict');
    }

    if (existingId === undefined) {
      const id = uuidv7(ctx.clock);

      await tx.insert(syntheticParent).values({
        orgId,
        id,
        personId: SYNTHETIC_ACTOR,
        label: input.label,
      });

      return { id, outcome: 'created' };
    }

    const target = and(
      eq(syntheticParent.orgId, orgId),
      eq(syntheticParent.id, existingId),
    );

    const [row] = await tx
      .select({ label: syntheticParent.label })
      .from(syntheticParent)
      .where(target)
      .for('update');

    if (row === undefined) {
      throw new CommandRejected('commit_conflict');
    }

    if (row.label === input.label) {
      return { id: existingId, outcome: 'unchanged' };
    }

    await tx.update(syntheticParent).set({ label: input.label }).where(target);

    return { id: existingId, outcome: 'updated' };
  },
});

export function fakeWrite(key: ExternalKey, label: string): PlannedWrite {
  return {
    op: fakeWriter.op,
    key,
    aliases: [{ ...key, type: `${key.type}_alias` }],
    input: { label },
  };
}

const jobRecords = {
  'choirgenius.person': records['fake.person'],
  'choirgenius.thing': records['fake.thing'],
};

/** Use a legal persisted namespace while exercising the same synthetic mapper and writer. */
export function fakeJobConnector(options: {
  password: string;
  data: FakeConfig;
  attempt?: (
    n: number,
    ctx: import('./connector.ts').ConnectorContext<
      unknown,
      { password: string }
    >,
  ) => Promise<void>;
}) {
  let attempts = 0;
  const connector: Connector<unknown, { password: string }, typeof jobRecords> =
    {
      kind: 'choirgenius',
      records: jobRecords,
      configSchema: z.strictObject({ pageSize: z.int().positive() }),
      credentialsSchema: z.strictObject({ password: z.string() }),
      check(ctx) {
        if (ctx.credentials.password !== options.password)
          return Promise.reject(new ImportError('auth_failed'));
        return Promise.resolve();
      },
      async fetch(ctx, out) {
        await connector.check(ctx);
        await options.attempt?.(++attempts, ctx);
        await fakeConnector.fetch(
          { ...ctx, config: options.data, credentials: {} },
          {
            write(kind, record) {
              return out.write(
                kind === 'fake.person'
                  ? 'choirgenius.person'
                  : 'choirgenius.thing',
                record,
              );
            },
          },
        );
      },
    };
  return connector;
}

/** Product rows exercise the wipe policy and the actual login audience. */
export const fakePersonWriter = defineWriter<FakeConfig['people'][number]>({
  op: 'fake.org_person',
  entityType: 'org_person',
  input: records['fake.person'],
  async write(tx, ctx, { existingId, input }) {
    const fields = { givenName: input.name, email: input.email };
    if (existingId) {
      const { changed } = await updateOrgPerson(tx, ctx, {
        orgPersonId: existingId,
        patch: fields,
      });
      await grantRole(tx, ctx, { orgPersonId: existingId, role: 'member' });
      return {
        id: existingId,
        outcome: changed.length ? 'updated' : 'unchanged',
      };
    }
    const { orgPersonId } = await createOrgPerson(tx, ctx, fields);
    await grantRole(tx, ctx, { orgPersonId, role: 'member' });
    return { id: orgPersonId, outcome: 'created' };
  },
});

export const fakeStage = stage('standalone');
export const fakeJobStage = stage('job');
export const fakePeopleStage = stage('people');
function stage(mode: 'standalone' | 'job' | 'people') {
  const job = mode !== 'standalone';
  return defineStage({
    name: 'fake.map',
    after: [],
    kinds: [fakeIdentity, fakeClassification],

    async run(input) {
      const { sources, snapshot } = input;
      const writes: PlannedWrite[] = [];
      const keys: ExternalKey[] = [];

      for (const { id: sourceId, connector } of sources) {
        if (job && connector !== 'choirgenius') continue;
        let position = 0;

        const people = job
          ? snapshot.read(sourceId, jobRecords, 'choirgenius.person')
          : snapshot.read(sourceId, records, 'fake.person');
        for await (const person of people) {
          const key = { sourceId, type: 'fake.person', id: person.id };

          const include = input.decide(fakeIdentity, {
            subjectKey: subjectKey(sourceId, key.type, key.id),
            subject: person,
            proposal: { name: person.name, email: person.email },
            defaultValue: true,
            blocking: true,
            sortKey: String(position++).padStart(8, '0'),
          });

          if (include) {
            keys.push(key);
            const write = fakeWrite(key, 'Synthetic person');
            writes.push(
              mode === 'people'
                ? { ...write, op: fakePersonWriter.op, input: person }
                : write,
            );
          }
        }

        const things = job
          ? snapshot.read(sourceId, jobRecords, 'choirgenius.thing')
          : snapshot.read(sourceId, records, 'fake.thing');
        for await (const thing of things) {
          const key = { sourceId, type: 'fake.thing', id: thing.id };

          const include = input.decide(fakeClassification, {
            subjectKey: subjectKey(sourceId, key.type, key.id),
            subject: thing,
            proposal: { label: thing.label },
            defaultValue: true,
            blocking: false,
            sortKey: String(position++).padStart(8, '0'),
          });

          if (include) {
            keys.push(key);
            writes.push(fakeWrite(key, 'Synthetic thing'));
          }
        }
      }

      return { writes, data: keys };
    },
  });
}

export { peopleFixture } from '../mapping/testing.ts';
export { fakeCg } from '../connectors/choirgenius/fixtures/fake-cg.ts';
export { renderChoirGeniusSchedule } from '../connectors/choirgenius/fixtures/render.ts';
export {
  roundTripFixture,
  importedRows,
  type ReviewItem,
  type DecisionInput,
} from '../testing/roundtrip.ts';
