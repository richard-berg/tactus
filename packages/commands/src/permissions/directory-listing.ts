import {
  AudienceError,
  compileAudience,
  loadAudienceCatalog,
  resolveAudience,
} from '@tactus/audience';
import type { Temporal } from '@tactus/clock';
import { getPolicyAudience, schema, type DbExecutor } from '@tactus/db';
import { sql, type SQL } from 'drizzle-orm';

/** Apply to org_person before pagination or a direct profile lookup. */
export async function directoryListing(
  db: DbExecutor,
  orgId: string,
  now: Temporal.Instant,
): Promise<SQL> {
  try {
    const expr = await getPolicyAudience(db, 'directory_listing');
    if (!expr) return sql`false`;
    const catalog = await loadAudienceCatalog(db, { orgId, expr });
    const resolved = resolveAudience(expr, { catalog, now });
    const { query } = compileAudience(resolved, { orgId, now });
    return sql`${schema.orgPerson.id} in (${query})`;
  } catch (error) {
    if (error instanceof AudienceError) return sql`false`;
    throw error;
  }
}
