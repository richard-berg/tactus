import { createHash, createHmac, pbkdf2, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { escapeIdentifier, escapeLiteral, type ClientBase } from 'pg';

/** Postgres roles (ADR-021). `bootstrapRoles()` creates them; `checkRolePosture()` checks them. */
export const ROLES = {
  app: 'tactus_app',
  migrator: 'tactus_migrator',
  /** graphile-worker's queue (#156): no privileges outside `graphile_worker`. */
  worker: 'tactus_worker',
} as const;

export type RoleKey = keyof typeof ROLES;

// Every role gets exactly these attributes. Keys are `pg_roles` columns.
const ATTRIBUTES = [
  ['rolcanlogin', 'LOGIN', true],
  ['rolsuper', 'SUPERUSER', false],
  ['rolbypassrls', 'BYPASSRLS', false],
  ['rolcreatedb', 'CREATEDB', false],
  ['rolcreaterole', 'CREATEROLE', false],
  ['rolreplication', 'REPLICATION', false],
] as const;

type Attribute = (typeof ATTRIBUTES)[number][0];

const keyword = (name: string, on: boolean) => (on ? name : `NO${name}`);

const pbkdf2Async = promisify(pbkdf2);
const SCRAM_ITERATIONS = 4096;

/**
 * The SCRAM-SHA-256 verifier Postgres would store for `password` (RFC 5802/7677, Postgres's
 * format). Postgres stores a pre-hashed verifier as is, so the cleartext never reaches the
 * server, its statement log, or its error log. Postgres runs SASLprep first; that's the identity
 * for ASCII, which is why `bootstrapRoles()` accepts only printable ASCII.
 */
async function scramVerifier(password: string): Promise<string> {
  const salt = randomBytes(16);
  const salted = await pbkdf2Async(
    password,
    salt,
    SCRAM_ITERATIONS,
    32,
    'sha256',
  );
  const hmac = (key: string) =>
    createHmac('sha256', salted).update(key).digest();
  const storedKey = createHash('sha256').update(hmac('Client Key')).digest();
  const serverKey = hmac('Server Key');
  const b64 = (bytes: Buffer) => bytes.toString('base64');
  return `SCRAM-SHA-256$${String(SCRAM_ITERATIONS)}:${b64(salt)}$${b64(storedKey)}:${b64(serverKey)}`;
}

/**
 * Creates `tactus_app`, `tactus_migrator`, and `tactus_worker`, or corrects their attributes and resets their
 * passwords if they exist (ADR-021). Run it as an admin before `migrate()`. It's idempotent, and
 * it takes `tactus_worker` out of any role it was made a member of.
 * Passwords must be non-empty printable ASCII; only their SCRAM verifiers are sent to Postgres.
 */
export async function bootstrapRoles(
  admin: ClientBase,
  passwords: { app: string; migrator: string; worker: string },
): Promise<void> {
  for (const key of ['migrator', 'app', 'worker'] as const) {
    // Empty means no password to Postgres, which would block login. The message never includes it.
    if (!/^[\x20-\x7e]+$/.test(passwords[key])) {
      throw Object.assign(
        new Error(
          'bootstrapRoles(): each password must be non-empty printable ASCII',
        ),
        { role: key },
      );
    }
  }
  for (const key of ['migrator', 'app', 'worker'] as const) {
    const role = ROLES[key];
    const password = `PASSWORD ${escapeLiteral(await scramVerifier(passwords[key]))}`;
    const { rows } = await admin.query<Record<Attribute, boolean>>(
      `select ${ATTRIBUTES.map(([column]) => column).join(', ')} from pg_roles where rolname = $1`,
      [role],
    );
    const current = rows[0];
    if (!current) {
      const attributes = ATTRIBUTES.map(([, name, on]) => keyword(name, on));
      await admin.query(
        `CREATE ROLE ${escapeIdentifier(role)} WITH ${attributes.join(' ')} ${password}`,
      );
      continue;
    }
    // Only the attributes that differ: naming SUPERUSER, REPLICATION, or BYPASSRLS at all needs a
    // superuser, which Cloud SQL's admin isn't.
    const changes = ATTRIBUTES.filter(
      ([column, , on]) => current[column] !== on,
    ).map(([, name, on]) => keyword(name, on));
    await admin.query(
      `ALTER ROLE ${escapeIdentifier(role)} WITH ${[...changes, password].join(' ')}`,
    );
  }
  await revokeMemberships(admin, ROLES.worker);
}

/** Takes `role` out of every role it's a member of (#156: the queue's role is a member of none). */
async function revokeMemberships(admin: ClientBase, role: string) {
  const { rows } = await admin.query<{ parent: string }>(
    `select p.rolname as parent from pg_auth_members m
     join pg_roles p on p.oid = m.roleid
     join pg_roles r on r.oid = m.member
     where r.rolname = $1`,
    [role],
  );
  for (const { parent } of rows) {
    await admin.query(
      `REVOKE ${escapeIdentifier(parent)} FROM ${escapeIdentifier(role)}`,
    );
  }
}

/** Every object `role` owns in the current database, plus shared objects such as databases. */
export async function ownedObjects(
  client: ClientBase,
  role: string,
): Promise<string[]> {
  const { rows } = await client.query<{ object: string }>(
    `select pg_describe_object(d.classid, d.objid, d.objsubid) as object
     from pg_shdepend d
     where d.deptype = 'o'
       and d.refclassid = 'pg_authid'::regclass
       and d.refobjid = (select oid from pg_roles where rolname = $1)
       and d.dbid in (0, (select oid from pg_database where datname = current_database()))
     order by 1`,
    [role],
  );
  return rows.map((row) => row.object);
}

/**
 * Checks the connected `current_user` against the posture its role needs (ADR-021). Returns one
 * message per problem; an empty array means it's fine.
 */
export async function checkRolePosture(
  client: ClientBase,
  role: RoleKey,
): Promise<string[]> {
  const { rows } = await client.query<
    Record<Attribute, boolean> & { name: string; member_of: string[] }
  >(
    `select r.rolname as name, ${ATTRIBUTES.map(([column]) => `r.${column}`).join(', ')},
       array(select m.roleid::regrole::text from pg_auth_members m
             where m.member = r.oid order by 1) as member_of
     from pg_roles r where r.rolname = current_user`,
  );
  const current = rows[0];
  if (!current) throw new Error("checkRolePosture(): can't read current_user");
  const { name } = current;
  const problems: string[] = [];
  if (name !== ROLES[role]) {
    problems.push(`connected as ${name}; expected ${ROLES[role]}`);
  }
  if (current.rolsuper) problems.push(`${name} is a superuser`);
  for (const [column, attribute] of [
    ['rolbypassrls', 'BYPASSRLS'],
    ['rolcreaterole', 'CREATEROLE'],
    ['rolcreatedb', 'CREATEDB'],
    ['rolreplication', 'REPLICATION'],
  ] as const) {
    if (current[column]) problems.push(`${name} has ${attribute}`);
  }
  for (const parent of current.member_of) {
    problems.push(`${name} is a member of ${parent}`);
  }
  if (role === 'worker') {
    // It would let the queue's role make schemas of its own.
    const { rows: database } = await client.query<{ name: string }>(
      `select current_database() as name
       where has_database_privilege(current_database(), 'CREATE')`,
    );
    for (const row of database) {
      problems.push(`${name} has CREATE on database ${row.name}`);
    }
  }
  if (role === 'app' || role === 'worker') {
    for (const object of await ownedObjects(client, name)) {
      problems.push(`${name} owns ${object}`);
    }
  }
  return problems;
}
