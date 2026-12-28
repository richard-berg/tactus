import { CommandRejected } from '@tactus/commands';
import { uuidv7 } from '@tactus/db';
import type { ExternalKey } from '@tactus/domain';
import { SYNTHETIC_ACTOR, syntheticParent } from '@tactus/test-db/fixtures';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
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

export const fakeStage = defineStage({
  name: 'fake.map',
  after: [],
  kinds: [fakeIdentity, fakeClassification],

  async run(input) {
    const { sources, snapshot } = input;
    const writes: PlannedWrite[] = [];
    const keys: ExternalKey[] = [];

    for (const { id: sourceId } of sources) {
      let position = 0;

      for await (const person of snapshot.read(
        sourceId,
        records,
        'fake.person',
      )) {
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
          writes.push(fakeWrite(key, 'Synthetic person'));
        }
      }

      for await (const thing of snapshot.read(
        sourceId,
        records,
        'fake.thing',
      )) {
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
