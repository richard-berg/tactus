import { getOrg, schema, uuidv7 } from '@tactus/db';
import {
  ImportFingerprint,
  ImportJson,
  REVIEW_ITEM_STATUSES,
  type ImportReviewCounts,
  ImportRunCounts,
} from '@tactus/domain';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandRejected } from '../errors.ts';
import { CreateOrgInput } from '../people/orgs.ts';
import { lockImportRun, refuseImportActor } from './shared.ts';

const { importReviewItem, importRun } = schema;

export const MappingReviewItem = z.strictObject({
  kind: z.string().min(1),
  subjectKey: z.string(),
  fingerprint: ImportFingerprint,
  blocking: z.boolean(),
  status: z.enum(REVIEW_ITEM_STATUSES),
  proposal: ImportJson,
  defaultValue: ImportJson,
  sortKey: z.string(),
});

export type MappingReviewItem = z.infer<typeof MappingReviewItem>;

/**
 * Call at the typed mapping boundary with the registered review kind.
 * The command independently validates the JSON storage contract.
 */
export function validateMappingReviewItem<P, V>(
  kind: {
    kind: string;
    proposal: z.ZodType<P>;
    value: z.ZodType<V>;
  },
  item: Omit<MappingReviewItem, 'kind' | 'proposal' | 'defaultValue'> & {
    proposal: P;
    defaultValue: V;
  },
): MappingReviewItem {
  const proposal = kind.proposal.safeParse(item.proposal);
  const defaultValue = kind.value.safeParse(item.defaultValue);

  if (!proposal.success || !defaultValue.success) {
    throw new CommandRejected('invalid_review_item', { status: 422 });
  }

  const checked = MappingReviewItem.safeParse({
    ...item,
    kind: kind.kind,
    proposal: proposal.data,
    defaultValue: defaultValue.data,
  });

  if (!checked.success) {
    throw new CommandRejected('invalid_review_item', { status: 422 });
  }

  return checked.data;
}

export const RecordMappingInput = z.strictObject({
  runId: z.uuid(),
  mappingId: z.uuid().optional(),
  org: CreateOrgInput.pick({ name: true, timeZone: true }).strict().optional(),
  items: z.array(MappingReviewItem),
  planned: ImportRunCounts.shape.planned,
  dropped: ImportRunCounts.shape.dropped,
});

export type RecordMappingInput = z.infer<typeof RecordMappingInput>;

function emptyReviewCounts(): ImportReviewCounts {
  return {
    pending: 0,
    decided: 0,
    defaulted: 0,
  };
}

export async function recordMapping(
  tx: CommandTx,
  ctx: HandlerContext,
  input: RecordMappingInput,
): Promise<ImportRunCounts> {
  const { runId, items } = input;
  const { orgId, orgName, timeZone } = await lockImportRun(
    tx,
    ctx,
    runId,
    input.mappingId,
  );

  // Pre-upgrade runs pin the exact inputs of their first successful mapping.
  // If a concurrent pass already pinned other settings, preserve its preview.
  if (
    orgName !== null &&
    input.org &&
    (orgName !== input.org.name || timeZone !== input.org.timeZone)
  )
    throw new CommandRejected('commit_conflict', { status: 409 });
  const pin = orgName === null ? (input.org ?? (await getOrg(tx))) : undefined;

  const reviews = new Map<string, ImportReviewCounts>();
  const subjects = new Map<string, Set<string>>();
  const total = emptyReviewCounts();

  for (const item of items) {
    const seen = subjects.get(item.kind) ?? new Set<string>();

    if (seen.has(item.subjectKey)) {
      throw new CommandRejected('duplicate_review_item', {
        status: 409,
      });
    }

    seen.add(item.subjectKey);
    subjects.set(item.kind, seen);

    const counts = reviews.get(item.kind) ?? emptyReviewCounts();
    counts[item.status] += 1;
    total[item.status] += 1;
    reviews.set(item.kind, counts);
  }

  const previous = await tx
    .delete(importReviewItem)
    .where(
      and(eq(importReviewItem.orgId, orgId), eq(importReviewItem.runId, runId)),
    )
    .returning({
      id: importReviewItem.id,
      kind: importReviewItem.kind,
      subjectKey: importReviewItem.subjectKey,
      fingerprint: importReviewItem.fingerprint,
    });

  // A review ID identifies the subject the admin saw. A decision in an
  // earlier stage can change its facts while leaving the subject key intact.
  const identity = ({
    kind,
    subjectKey,
    fingerprint,
  }: Pick<MappingReviewItem, 'kind' | 'subjectKey' | 'fingerprint'>) =>
    JSON.stringify([kind, subjectKey, fingerprint]);
  const previousIds = new Map(previous.map((row) => [identity(row), row.id]));

  // Bound the number of parameters in each INSERT while retaining
  // one transaction for the complete replacement.
  const insertSize = 500;

  for (let offset = 0; offset < items.length; offset += insertSize) {
    const rows = items.slice(offset, offset + insertSize).map((item) => ({
      orgId,
      runId,
      id: previousIds.get(identity(item)) ?? uuidv7(ctx.clock),
      kind: item.kind,
      subjectKey: item.subjectKey,
      fingerprint: item.fingerprint,
      blocking: item.blocking,
      status: item.status,
      proposal: item.proposal,
      defaultValue: item.defaultValue,
      sortKey: item.sortKey,
    }));

    await tx.insert(importReviewItem).values(rows);
  }

  const counts: ImportRunCounts = {
    entities: {},
    ...(input.planned && { planned: input.planned }),
    reviews: Object.fromEntries(reviews),
    ...(input.dropped && { dropped: input.dropped }),
  };

  await tx
    .update(importRun)
    .set({ counts, ...(pin && { orgName: pin.name, timeZone: pin.timeZone }) })
    .where(and(eq(importRun.orgId, orgId), eq(importRun.id, runId)));

  await tx.emit({
    type: 'import.mapping_recorded',
    runId,
    ...total,
  });

  return counts;
}

export const recordMappingCommand = defineCommand({
  type: 'import.record_mapping',
  scope: 'org',
  system: ['job.import.map', 'job.import.commit'],
  input: RecordMappingInput,
  allowNoEvent: false,
  authorize: refuseImportActor,
  handler: recordMapping,
});
