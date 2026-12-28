import { AudienceError, isAudienceMember } from '@tactus/audience';
import type { Temporal } from '@tactus/clock';
import { getPolicyAudience, type DbExecutor } from '@tactus/db';

/** Login is independent of capabilities. Resolve only this person at the wall clock. */
export async function hasLoginAccess(
  db: DbExecutor,
  {
    orgId,
    orgPersonId,
    at,
  }: { orgId: string; orgPersonId: string; at: Temporal.Instant },
): Promise<boolean> {
  try {
    const expr = await getPolicyAudience(db, 'login_access');
    return (
      expr !== null &&
      (await isAudienceMember(db, expr, { orgId, orgPersonId, now: at }))
    );
  } catch (error) {
    if (error instanceof AudienceError) return false;
    throw error;
  }
}
