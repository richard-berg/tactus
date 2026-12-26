import { escapeIdentifier, type ClientBase } from 'pg';
import { bootstrapRoles, ROLES } from './roles.ts';

/** Provision the roles and database on a dedicated admin connection, outside a transaction. */
export async function bootstrapDatabase(
  admin: ClientBase,
  {
    database,
    passwords,
  }: {
    database: string;
    passwords: Parameters<typeof bootstrapRoles>[1];
  },
): Promise<{ createdDatabase: boolean }> {
  if (
    typeof database !== 'string' ||
    !/^[a-z_][a-z0-9_]{0,62}$/.test(database)
  ) {
    throw new RangeError('invalid database name');
  }
  try {
    await bootstrapRoles(admin, passwords);
    return await ensureOwner(admin, database);
  } catch (error) {
    // A server error can quote the statement, including a SCRAM verifier. Keep only SQLSTATE.
    const failure = new Error('database bootstrap failed');
    if (
      error instanceof Error &&
      'code' in error &&
      typeof error.code === 'string' &&
      /^[0-9A-Z]{5}$/.test(error.code)
    ) {
      Object.assign(failure, { code: error.code });
    }
    throw failure;
  }
}

async function ensureOwner(admin: ClientBase, database: string) {
  // PG16+ tracks grants separately by grantor. ADMIN from another grantor doesn't imply SET.
  const { rows } = await admin.query<{
    owned: boolean | null;
    can_set: boolean;
    self_inherit: boolean | null;
  }>(
    `select (select datdba = $2::regrole from pg_database where datname = $1) as owned,
            a.rolsuper or pg_has_role(a.oid, $2::regrole, 'SET') as can_set,
            m.inherit_option as self_inherit
       from pg_roles a
       left join pg_auth_members m on m.roleid = $2::regrole
         and m.member = a.oid and m.grantor = a.oid
       where a.rolname = current_user`,
    [database, ROLES.migrator],
  );
  const state = rows[0];
  if (!state) throw new Error('cannot determine database ownership');
  if (state.owned) return { createdDatabase: false };

  const name = escapeIdentifier(database);
  const owner = escapeIdentifier(ROLES.migrator);
  const createdDatabase = state.owned === null;
  if (!state.can_set) {
    await admin.query(
      `GRANT ${owner} TO CURRENT_USER WITH SET TRUE, INHERIT FALSE`,
    );
  }
  try {
    if (createdDatabase) {
      await admin.query(`CREATE DATABASE ${name} OWNER ${owner}`);
    } else {
      await admin.query(`ALTER DATABASE ${name} OWNER TO ${owner}`);
    }
    return { createdDatabase };
  } finally {
    if (!state.can_set) {
      // Restore even a pre-existing self-grant. Other grantors' rows are never ours to revoke.
      if (state.self_inherit === null) {
        await admin.query(
          `REVOKE ${owner} FROM CURRENT_USER GRANTED BY CURRENT_USER`,
        );
      } else if (state.self_inherit) {
        await admin.query(
          `GRANT ${owner} TO CURRENT_USER WITH SET FALSE, INHERIT TRUE`,
        );
      } else {
        await admin.query(
          `REVOKE SET OPTION FOR ${owner} FROM CURRENT_USER GRANTED BY CURRENT_USER`,
        );
      }
    }
  }
}
