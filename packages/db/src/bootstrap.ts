import { escapeIdentifier, type ClientBase } from 'pg';
import { bootstrapRoles, ROLES } from './roles.ts';

/** Provision the roles and database on a dedicated admin connection outside a transaction. */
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
    // A server error can quote the statement, including its SCRAM verifier.
    const failure = new Error('database bootstrap failed');
    if (
      error instanceof Error &&
      'code' in error &&
      typeof error.code === 'string' &&
      /^[0-9A-Z]{5}$/.test(error.code) &&
      !Object.values(passwords).includes(error.code)
    ) {
      Object.assign(failure, { code: error.code });
    }
    throw failure;
  }
}

async function ensureOwner(admin: ClientBase, database: string) {
  const { rows } = await admin.query<{
    owned: boolean | null;
    can_set: boolean;
  }>(
    `select (select datdba = $2::regrole from pg_database where datname = $1) as owned,
            rolsuper or pg_has_role(oid, $2::regrole, 'SET') as can_set
       from pg_roles where rolname = current_user`,
    [database, ROLES.migrator],
  );
  const state = rows[0];
  if (!state) throw new Error('cannot determine database ownership');
  if (state.owned) return { createdDatabase: false };

  const name = escapeIdentifier(database);
  const owner = escapeIdentifier(ROLES.migrator);
  const createdDatabase = state.owned === null;
  const restore = state.can_set ? undefined : await grantSet(admin, owner);
  try {
    if (createdDatabase) {
      await admin.query(`CREATE DATABASE ${name} OWNER ${owner}`);
    } else {
      await admin.query(`ALTER DATABASE ${name} OWNER TO ${owner}`);
    }
    return { createdDatabase };
  } finally {
    await restore?.();
  }
}

async function grantSet(admin: ClientBase, owner: string) {
  // PG16+ tracks membership per grantor. Prefer a direct ADMIN option, otherwise
  // pin the inherited source explicitly for both the grant and its cleanup.
  const { rows } = await admin.query<{
    grantor: string;
    prior_inherit: boolean | null;
  }>(
    `select g.rolname as grantor, prior.inherit_option as prior_inherit
       from pg_auth_members source
       join pg_roles g on g.oid = source.member
       join pg_roles recipient on recipient.rolname = current_user
       left join pg_auth_members prior
         on prior.roleid = source.roleid and prior.member = recipient.oid
        and prior.grantor = g.oid
      where source.roleid = $1::regrole and source.admin_option
        and pg_has_role(g.oid, 'USAGE')
      order by (g.oid = recipient.oid) desc, g.oid
      limit 1`,
    [ROLES.migrator],
  );
  const source = rows[0];
  if (!source) throw new Error('cannot determine role grantor');
  const grantor = escapeIdentifier(source.grantor);
  await admin.query(
    `GRANT ${owner} TO CURRENT_USER WITH SET TRUE, INHERIT FALSE GRANTED BY ${grantor}`,
  );
  return async () => {
    // SET was false on every prior row. Neither GRANT changes ADMIN.
    if (source.prior_inherit === null) {
      await admin.query(
        `REVOKE ${owner} FROM CURRENT_USER GRANTED BY ${grantor}`,
      );
    } else if (source.prior_inherit) {
      await admin.query(
        `GRANT ${owner} TO CURRENT_USER WITH SET FALSE, INHERIT TRUE GRANTED BY ${grantor}`,
      );
    } else {
      await admin.query(
        `REVOKE SET OPTION FOR ${owner} FROM CURRENT_USER GRANTED BY ${grantor}`,
      );
    }
  };
}
