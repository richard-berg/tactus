// Shared lookups and error mapping for the structure commands.
import { schema } from '@tactus/db';
import { and, eq } from 'drizzle-orm';
import type { CommandTx } from '../define.ts';
import { CommandNotFound, CommandRejected } from '../errors.ts';
import { isUniqueViolation } from '../pg-error.ts';

const { ensemble, orgPerson, section } = schema;

/** Runs `write`, turning a unique violation of `constraint` into `CommandRejected('name_taken')`. */
export async function rejectTakenName<T>(
  constraint: string,
  write: () => Promise<T>,
): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (isUniqueViolation(error, constraint)) {
      throw new CommandRejected('name_taken', { status: 409 });
    }
    throw error;
  }
}

/** The tenant's ensemble, or `CommandNotFound`. */
export async function findEnsemble(
  tx: CommandTx,
  orgId: string,
  ensembleId: string,
): Promise<typeof ensemble.$inferSelect> {
  const [row] = await tx
    .select()
    .from(ensemble)
    .where(and(eq(ensemble.orgId, orgId), eq(ensemble.id, ensembleId)));
  if (!row) throw new CommandNotFound();
  return row;
}

/** The tenant's section, or `CommandNotFound`. */
export async function findSection(
  tx: CommandTx,
  orgId: string,
  sectionId: string,
): Promise<typeof section.$inferSelect> {
  const [row] = await tx
    .select()
    .from(section)
    .where(and(eq(section.orgId, orgId), eq(section.id, sectionId)));
  if (!row) throw new CommandNotFound();
  return row;
}

/** Throws `CommandNotFound` unless the tenant has the OrgPerson. */
export async function requireOrgPerson(
  tx: CommandTx,
  orgId: string,
  orgPersonId: string,
): Promise<void> {
  const [row] = await tx
    .select({ id: orgPerson.id })
    .from(orgPerson)
    .where(and(eq(orgPerson.orgId, orgId), eq(orgPerson.id, orgPersonId)));
  if (!row) throw new CommandNotFound();
}

/**
 * Locks the ensemble row (`FOR NO KEY UPDATE`), as `tactus_section_no_cycle()` does, so a hierarchy
 * check made after it can't race another re-parenting in the same ensemble.
 */
export async function lockEnsemble(
  tx: CommandTx,
  orgId: string,
  ensembleId: string,
): Promise<void> {
  await tx
    .select({ id: ensemble.id })
    .from(ensemble)
    .where(and(eq(ensemble.orgId, orgId), eq(ensemble.id, ensembleId)))
    .for('no key update');
}
