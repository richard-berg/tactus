import { AsyncLocalStorage } from 'node:async_hooks';
import { Temporal, type Clock } from '@tactus/clock';
import { authStore, uuidv7 } from '@tactus/db';
import {
  createAdapterFactory,
  type CustomAdapter,
  type DBAdapter,
  type DBAdapterInstance,
  type Where,
} from 'better-auth/adapters';
import { APIError } from 'better-auth/api';
import { z } from 'zod';
import {
  authActor,
  authClient,
  failAuthScope,
  withAuthScope,
} from './scope.ts';

type Store = ReturnType<typeof authStore>;
type Login = NonNullable<Awaited<ReturnType<Store['lockLogin']>>>;
type Link = Awaited<ReturnType<Store['accounts']>>[number];
type Session = NonNullable<Awaited<ReturnType<Store['createSession']>>>;
type Verification = NonNullable<Awaited<ReturnType<Store['latest']>>>;
type Client = ReturnType<typeof authClient>;
type Context = Parameters<typeof withAuthScope>[1];

interface Dependencies {
  readonly pool: Parameters<typeof withAuthScope>[0]['pool'];
  readonly clock: Clock;
  readonly displayName: (
    person: Pick<Login, 'givenName' | 'familyName' | 'preferredName'>,
  ) => string;

  readonly signInIdentifier: (email: string) => string;
}

interface SignInResult {
  readonly headers: Headers;
  readonly response: {
    readonly token: string;
    readonly user: {
      readonly id: string;
      readonly email: string;
      readonly emailVerified: boolean;
    };
  };
}

interface AuthInstance {
  readonly api: {
    sendVerificationOTP(input: {
      body: { email: string; type: 'sign-in' };
    }): Promise<unknown>;
    signInEmailOTP(input: {
      body: { email: string; otp: string };
      returnHeaders: true;
    }): Promise<SignInResult>;
  };
}

interface AdapterOptions {
  readonly database: DBAdapterInstance;
  readonly verification: {
    readonly disableCleanup: true;
  };
  readonly advanced: {
    readonly database: {
      readonly generateId: () => string;
    };
  };
}

type Key = NonNullable<Awaited<ReturnType<Store['lockCredential']>>>;
type PasskeyAction =
  | 'registerOptions'
  | 'register'
  | 'signInOptions'
  | 'signIn'
  | 'list'
  | 'delete';

interface PasskeyFlow {
  readonly client: Client;
  readonly action: PasskeyAction;
  latest?: Verification;
  consumed?: Verification;
  key?: Key;
  advanced?: boolean;
  issued?: Session;
}

const counter = z.int().min(0).max(4294967295);
const keyInput = z.strictObject({
  id: z.uuidv7(),
  userId: z.uuid(),
  name: z.string().max(60).nullish(),
  credentialID: z.string().min(1),
  publicKey: z.string().min(1),
  counter,
  deviceType: z.string().min(1),
  backedUp: z.boolean(),
  aaguid: z.string().nullish(),
  // An omitted or empty list arrives as ''. Splitting it would produce [''].
  transports: z
    .string()
    .nullish()
    .transform((value) => value || null),
  createdAt: z.iso.datetime({ offset: true }),
});

function keyRow({ personId, createdAt, ...fields }: Key) {
  return { ...fields, userId: personId, createdAt: createdAt.toString() };
}

interface Flow {
  readonly client: Client;
  readonly kind: 'issue' | 'verify';
  readonly person: Login;
  readonly email: string;
  // Better Auth identifies codes by address. Only its in-memory calls see
  // that identifier. All storage operations use the keyed identifier.
  readonly pluginIdentifier: string;
  readonly storedIdentifier: string;
  readonly lockIdentifier: string;
  active: boolean;
  latest: Verification | undefined;
  consumed: Verification | undefined;
  restored: boolean;
  resolved: boolean;
  reserved: boolean;
  links: Map<string, Link> | undefined;
  revoked: boolean;
  promoted: boolean;
  issued: Session | undefined;
  createdCode: boolean;
}

function denied(): never {
  throw new Error('unsupported auth database operation');
}

function required<T>(value: T | undefined | null): T {
  if (value === undefined || value === null) denied();
  return value;
}

function check(condition: boolean): asserts condition {
  if (!condition) denied();
}

function model(name: string) {
  switch (name) {
    case 'user':
    case 'session':
    case 'verification':
    case 'account':
    case 'passkey':
      return name;
    default:
      throw new Error('unmapped auth model');
  }
}

function fields(value: object, allowed: readonly string[]): void {
  check(
    Reflect.ownKeys(value).every(
      (key) => typeof key === 'string' && allowed.includes(key),
    ),
  );
}

function clause(
  where: readonly Where[] | undefined,
  field: string,
  operator: Where['operator'] = 'eq',
): string {
  const item = where?.[0];
  check(
    where?.length === 1 &&
      item !== undefined &&
      item.field === field &&
      (item.operator ?? 'eq') === operator &&
      (item.connector ?? 'AND') === 'AND' &&
      (item.mode ?? 'sensitive') === 'sensitive' &&
      typeof item.value === 'string' &&
      item.value.length > 0,
  );
  return item.value;
}

function instant(value: string) {
  return Temporal.Instant.from(value);
}

const timestamp = z.iso.datetime({ offset: true }).transform(instant);

const verificationInput = z.strictObject({
  id: z.string().min(1),
  identifier: z.string().min(1),
  value: z.string().min(1),
  expiresAt: timestamp,
  createdAt: timestamp,
  updatedAt: timestamp,
});

const sessionInput = z.strictObject({
  id: z.uuidv7(),
  userId: z.uuid(),
  token: z.string().min(1),
  expiresAt: timestamp,
  createdAt: timestamp,
  updatedAt: timestamp,
  ipAddress: z.string().nullable().optional(),
  userAgent: z.string().nullable().optional(),
});

const sessionRefresh = z.strictObject({
  expiresAt: timestamp,
  updatedAt: timestamp,
});

const firstVerification = z.strictObject({
  emailVerified: z.literal(true),
  updatedAt: timestamp.optional(),
});

function dates(row: Pick<Session, 'createdAt' | 'updatedAt'>) {
  return {
    createdAt: row.createdAt.toString(),
    updatedAt: row.updatedAt.toString(),
  };
}

function sessionRow(row: Session) {
  return {
    id: row.id,
    userId: row.personId,
    token: row.token,
    expiresAt: row.expiresAt.toString(),
    ...dates(row),
  };
}

function accountRow(row: Link) {
  return {
    id: row.id,
    userId: row.personId,
    providerId: row.providerId,
    accountId: row.accountId,
    ...dates(row),
  };
}

function verificationRow(row: Verification, identifier = row.identifier) {
  return {
    id: row.id,
    identifier,
    value: row.value,
    expiresAt: row.expiresAt.toString(),
    ...dates(row),
  };
}

function userRow(row: Login, displayName: Dependencies['displayName']) {
  return {
    id: row.id,
    email: required(row.loginEmail),
    locale: row.locale,
    timeZone: row.timeZone,
    emailVerified: row.emailVerified,
    name: displayName(row),
    image: null,
    createdAt: '1970-01-01T00:00:00Z',
    updatedAt: '1970-01-01T00:00:00Z',
  };
}

type Read = Parameters<CustomAdapter['findOne']>[0];
type ReadMany = Parameters<CustomAdapter['findMany']>[0];
type Create = Parameters<CustomAdapter['create']>[0];
type Update = Parameters<CustomAdapter['update']>[0];
type Remove = Parameters<CustomAdapter['delete']>[0];

function storage(
  deps: Dependencies,
  flows: AsyncLocalStorage<Flow>,
  passkeys: AsyncLocalStorage<PasskeyFlow>,
): CustomAdapter {
  function db() {
    return authStore(authClient().rows);
  }

  function ceremony(...allowed: PasskeyAction[]) {
    const state = required(passkeys.getStore());
    check(state.client === authClient() && allowed.includes(state.action));
    return state;
  }

  function owner() {
    const actor = authActor();
    check(actor.kind === 'person');
    return actor.personId;
  }

  async function readKey(where: readonly Where[]) {
    const state = ceremony('delete', 'signIn');
    check(!state.key);
    let key: Key | undefined;
    if (state.action === 'delete') {
      key = await db().lockPasskey(owner(), clause(where, 'id'));
    } else {
      check(authActor().kind === 'anonymous' && !!state.consumed);
      key = await db().lockCredential(clause(where, 'credentialID'));
    }
    if (!key) return null;
    state.key = key;
    return keyRow(key);
  }

  function flow(): Flow {
    const state = flows.getStore();
    check(
      state !== undefined &&
        state.active &&
        state.client === authClient() &&
        authActor().kind === 'anonymous',
    );
    return state;
  }

  function verifiedLogin(): Flow {
    const state = flow();
    check(
      state.kind === 'verify' &&
        state.consumed !== undefined &&
        !state.restored &&
        state.resolved &&
        state.issued === undefined,
    );
    return state;
  }

  function cleanup(): Flow {
    const state = verifiedLogin();
    check(!state.person.emailVerified && state.reserved && !state.promoted);
    return state;
  }

  function identifier(value: string): Flow {
    const state = flow();
    check(
      value === state.pluginIdentifier ||
        (state.kind === 'verify' &&
          !state.person.emailVerified &&
          state.resolved &&
          value === state.lockIdentifier),
    );
    return state;
  }

  async function readUser(where: readonly Where[]) {
    if (where[0]?.field === 'email') {
      const state = flow();
      check(clause(where, 'email') === state.email);

      if (state.kind === 'verify') {
        check(
          state.consumed !== undefined && !state.restored && !state.resolved,
        );
        // The private signInEmailOTP invocation reaches this lookup only
        // after atomicVerifyOTP has accepted the submitted code.
        state.resolved = true;
      }
      return userRow(state.person, deps.displayName);
    }

    const id = clause(where, 'id');
    const state = flows.getStore();
    if (state) check(verifiedLogin().person.id === id);

    const row = await db().personById(id);
    if (state) {
      check(row !== undefined && row.loginEmail === state.email);
    }
    return row?.loginEmail ? userRow(row, deps.displayName) : null;
  }

  async function readLinks(where: readonly Where[]) {
    // Better Auth looks for provider logout URLs after deleting a session.
    // No social providers are configured. Never expose account links here.
    if (!flows.getStore() && where[0]?.field === 'userId') {
      clause(where, 'userId');
      return [];
    }
    const state = cleanup();
    if (where[0]?.field === 'id') {
      const id = clause(where, 'id');
      const row = required(required(state.links).get(id));
      check(row.personId === state.person.id);
      return [accountRow(row)];
    }

    check(clause(where, 'userId') === state.person.id);
    const rows = await db().accounts(state.person.id);
    check(rows.every((row) => row.personId === state.person.id));
    state.links = new Map(rows.map((row) => [row.id, row]));
    return rows.map(accountRow);
  }

  async function readVerification(where: readonly Where[]) {
    const key = clause(where, 'identifier');
    if (passkeys.getStore()) {
      const state = ceremony('register', 'signIn');
      // Only the plugin's random, signed challenge handles. Never OTPs or reservations.
      check(/^[a-zA-Z0-9_-]{32}$/.test(key) && !state.latest);
      const row = await db().latest(key);
      if (!row) return null;
      state.latest = row;
      return verificationRow(row);
    }
    const state = identifier(key);
    const otp = key === state.pluginIdentifier;
    const row = await db().latest(
      otp ? state.storedIdentifier : state.lockIdentifier,
    );
    if (otp) state.latest = row;
    return row ? verificationRow(row, key) : null;
  }

  async function readSession(where: readonly Where[], join: Read['join']) {
    check(!flows.getStore());
    // Read token and verified identity in a single PostgreSQL snapshot.
    // First verification may revoke an old token between two statements.
    const match = await db().session(clause(where, 'token'));
    if (!match) return null;
    const { session: row, person } = match;

    const actor = authActor();
    if (actor.kind === 'person') check(actor.personId === row.personId);
    if (!person.loginEmail || !person.emailVerified) return null;
    if (!join || Object.keys(join).length === 0) return sessionRow(row);

    fields(join, ['user']);
    const relation = required(join.user);
    check(relation.on.from === 'userId' && relation.on.to === 'id');
    return { ...sessionRow(row), user: userRow(person, deps.displayName) };
  }

  // Better Auth's callback signatures use caller-selected result generics.
  // Concrete implementations below construct only the model-specific rows.
  function findOne<T>(input: Read): Promise<T | null>;
  async function findOne(input: Read): Promise<unknown> {
    authClient();
    const { where, join } = input;
    if (input.model !== 'session') {
      check(!join || Object.keys(join).length === 0);
    }

    switch (model(input.model)) {
      case 'passkey':
        return readKey(where);
      case 'user':
        return readUser(where);
      case 'session':
        return readSession(where, join);
      case 'account':
        return (await readLinks(where))[0] ?? null;
      case 'verification':
        return readVerification(where);
    }
  }

  function findMany<T>(input: ReadMany): Promise<T[]>;
  async function findMany(input: ReadMany): Promise<unknown[]> {
    authClient();
    const where = required(input.where);
    check((input.offset ?? 0) === 0);
    check(!input.join || Object.keys(input.join).length === 0);
    check(Number.isSafeInteger(input.limit) && input.limit > 0);

    if (input.sortBy) {
      check(
        input.model === 'verification' &&
          input.sortBy.field === 'createdAt' &&
          input.sortBy.direction === 'desc' &&
          input.limit === 1,
      );
    }

    switch (model(input.model)) {
      case 'passkey': {
        ceremony('registerOptions', 'list');
        const id = owner();
        check(clause(where, 'userId') === id);
        return (await db().passkeys(id)).map(keyRow);
      }
      case 'verification': {
        const row = await readVerification(where);
        return row ? [row] : [];
      }
      case 'account': {
        const rows = await readLinks(where);
        // Never silently omit links during first verification.
        check(rows.length <= input.limit);
        return rows;
      }
      case 'session': {
        if (where[0]?.field === 'token') {
          const row = await readSession(where, undefined);
          return row ? [row] : [];
        }
        const state = cleanup();
        check(clause(where, 'userId') === state.person.id);
        return (await db().sessions(state.person.id))
          .slice(0, input.limit)
          .map(sessionRow);
      }
      case 'user':
        return denied();
    }
  }

  async function createVerification(data: unknown) {
    const value = verificationInput.parse(data);
    if (passkeys.getStore()) {
      const state = ceremony('registerOptions', 'signInOptions');
      check(/^[a-zA-Z0-9_-]{32}$/.test(value.identifier));
      const challenge = z
        .object({
          type: z.string(),
          userData: z.object({ id: z.string() }),
          expectedChallenge: z.string().min(1),
        })
        .parse(JSON.parse(value.value));
      if (state.action === 'registerOptions') {
        check(
          challenge.type === 'registration' &&
            challenge.userData.id === owner(),
        );
      } else {
        check(
          challenge.type === 'authentication' &&
            authActor().kind === 'anonymous' &&
            challenge.userData.id === '',
        );
      }
      return verificationRow(required(await db().createVerification(value)));
    }
    const state = identifier(value.identifier);
    const store = db();

    if (value.identifier === state.lockIdentifier) {
      const current = verifiedLogin();
      check(
        !current.person.emailVerified &&
          !current.reserved &&
          value.value === current.person.id,
      );

      // The person row has been locked since before the OTP endpoint ran.
      // A prior reservation cannot be silently overwritten. The physical
      // marker gets a UUIDv7 even when Better Auth supplies a deterministic ID.
      check((await store.latest(value.identifier)) === undefined);
      const row = required(
        await store.createVerification({
          ...value,
          id: uuidv7(deps.clock),
        }),
      );
      current.reserved = true;
      return verificationRow(row);
    }

    if (state.kind === 'issue') {
      check(!state.createdCode);
      check(/^[^:]+:0$/.test(value.value));
      await store.deleteVerifications(state.storedIdentifier);
      state.createdCode = true;
    } else {
      const consumed = required(state.consumed);
      check(!state.restored && !state.resolved);

      const separator = consumed.value.lastIndexOf(':');
      check(separator > 0);
      const hash = consumed.value.slice(0, separator);
      const attempts = consumed.value.slice(separator + 1);
      check(/^[0-4]$/.test(attempts));
      check(
        value.value === `${hash}:${String(Number(attempts) + 1)}` &&
          value.createdAt.equals(consumed.createdAt) &&
          value.expiresAt.equals(consumed.expiresAt),
      );
      check((await store.latest(state.storedIdentifier)) === undefined);
      state.restored = true;
    }

    const row = required(
      await store.createVerification({
        ...value,
        identifier: state.storedIdentifier,
        id: uuidv7(deps.clock),
      }),
    );
    return verificationRow(row, state.pluginIdentifier);
  }

  function create<T extends Record<string, unknown>>(
    input: Create & { data: T },
  ): Promise<T>;
  async function create(input: Create): Promise<unknown> {
    authClient();
    switch (model(input.model)) {
      case 'passkey': {
        const state = ceremony('register');
        const { userId, createdAt, ...data } = keyInput.parse(input.data);
        check(!!state.consumed && !state.key && userId === owner());
        const row = await db().createPasskey({
          ...data,
          personId: userId,
          createdAt: instant(createdAt),
        });
        if (!row) return null;
        state.key = row;
        return keyRow(row);
      }
      case 'verification':
        return createVerification(input.data);
      case 'session': {
        const data = sessionInput.parse(input.data);
        const keyFlow = passkeys.getStore();
        const state = keyFlow ? ceremony('signIn') : verifiedLogin();
        if ('person' in state) {
          check(
            data.userId === state.person.id &&
              (state.person.emailVerified || state.promoted) &&
              !state.reserved,
          );
        } else {
          check(
            state.advanced === true &&
              !state.issued &&
              data.userId === state.key?.personId,
          );
        }

        const row = required(
          await db().createSession({
            id: data.id,
            personId: data.userId,
            token: data.token,
            createdAt: data.createdAt,
            updatedAt: data.updatedAt,
            expiresAt: data.expiresAt,
          }),
        );
        state.issued = row;
        return sessionRow(row);
      }
      case 'user':
      case 'account':
        return denied();
    }
  }

  function update<T>(input: Update & { update: T }): Promise<T | null>;
  async function update(input: Update): Promise<unknown> {
    authClient();
    switch (model(input.model)) {
      case 'passkey': {
        const state = ceremony('signIn');
        const key = required(state.key);
        const patch = z.strictObject({ counter }).parse(input.update);
        check(
          !state.advanced &&
            clause(input.where, 'id') === key.id &&
            (patch.counter > key.counter ||
              (patch.counter === 0 && key.counter === 0)),
        );
        const row = required(
          await db().updateCounter(key.personId, key.id, patch.counter),
        );
        state.advanced = true;
        return keyRow(row);
      }
      case 'user': {
        firstVerification.parse(input.update);
        const state = cleanup();
        check(
          clause(input.where, 'id') === state.person.id &&
            required(state.links).size === 0 &&
            state.revoked,
        );

        const store = db();
        check((await store.accounts(state.person.id)).length === 0);
        const row = required(
          await store.verifyPerson(state.person.id, state.email),
        );
        state.promoted = true;
        return userRow(row, deps.displayName);
      }
      case 'session': {
        check(!flows.getStore() && authActor().kind === 'anonymous');
        const patch = sessionRefresh.parse(input.update);
        const row = await db().refreshSession(
          clause(input.where, 'token'),
          patch,
        );
        return row ? sessionRow(row) : null;
      }
      case 'verification':
      case 'account':
        return denied();
    }
  }

  async function remove(input: Remove): Promise<void> {
    authClient();
    switch (model(input.model)) {
      case 'passkey': {
        const key = required(ceremony('delete').key);
        check(clause(input.where, 'id') === key.id && key.personId === owner());
        check((await db().deletePasskey(owner(), key.id)).length === 1);
        return;
      }
      case 'account': {
        const state = cleanup();
        const id = clause(input.where, 'id');
        const links = required(state.links);
        const row = required(links.get(id));
        check(row.personId === state.person.id && !state.revoked);

        const deleted = await db().deleteAccount(state.person.id, id);
        check(deleted.length === 1 && deleted[0]?.id === id);
        links.delete(id);
        return;
      }

      case 'session': {
        check(!flows.getStore());
        const actor = authActor();
        // Better Auth requests expired-session cleanup even when refresh is disabled.
        // An as-of lookup must still return anonymous, leaving cleanup to a live request.
        if (actor.kind === 'anonymous' && authClient().readOnly) return;
        await db().deleteSession(
          clause(input.where, 'token'),
          actor.kind === 'person' ? actor.personId : undefined,
        );
        return;
      }

      case 'verification': {
        const key = clause(input.where, 'identifier');
        const state = identifier(key);

        if (key === state.lockIdentifier) {
          check(state.reserved);
          const removed = await db().deleteVerifications(key);
          check(removed.length === 1);
          state.reserved = false;
          return;
        }

        check(state.kind === 'issue' && !state.createdCode);
        await db().deleteVerifications(state.storedIdentifier);
        return;
      }

      case 'user':
        return denied();
    }
  }

  async function deleteMany(input: Remove): Promise<number> {
    authClient();
    switch (model(input.model)) {
      case 'session': {
        const state = cleanup();
        check(
          clause(input.where, 'userId') === state.person.id &&
            required(state.links).size === 0 &&
            !state.revoked,
        );
        const rows = await db().revokeSessions(state.person.id);
        state.revoked = true;
        return rows.length;
      }

      case 'verification': {
        const state = passkeys.getStore()
          ? ceremony('signIn', 'register')
          : flow();
        const where = input.where;

        if ('kind' in state && where.length === 1) {
          check(
            state.kind === 'issue' &&
              !state.createdCode &&
              clause(where, 'identifier') === state.pluginIdentifier,
          );
          return (await db().deleteVerifications(state.storedIdentifier))
            .length;
        }

        check(
          (!('kind' in state) || state.kind === 'verify') && where.length === 3,
        );
        const latest = required(state.latest);
        const identifier =
          'kind' in state ? state.pluginIdentifier : latest.identifier;
        check(
          clause(where.slice(0, 1), 'identifier') === identifier &&
            clause(where.slice(1, 2), 'id', 'ne') === latest.id,
        );
        const cutoff = instant(clause(where.slice(2), 'createdAt', 'lte'));
        check(cutoff.equals(latest.createdAt));

        return (await db().deleteOlder(latest.identifier, latest.id, cutoff))
          .length;
      }

      case 'passkey':
      case 'user':
      case 'account':
        return denied();
    }
  }

  function consumeOne<T>(input: Remove): Promise<T | null>;
  async function consumeOne(input: Remove): Promise<unknown> {
    authClient();
    check(model(input.model) === 'verification');
    const state = passkeys.getStore() ? ceremony('signIn', 'register') : flow();
    const latest = required(state.latest);
    check(
      (!('kind' in state) ||
        (state.kind === 'verify' &&
          latest.identifier === state.storedIdentifier)) &&
        state.consumed === undefined &&
        clause(input.where, 'id') === latest.id,
    );

    const row = await db().consume(latest.identifier, latest.id);
    if (!row) return null;
    state.consumed = row;
    return verificationRow(
      row,
      'kind' in state ? state.pluginIdentifier : row.identifier,
    );
  }

  function unsupported(input: { model: string }): Promise<never> {
    authClient();
    model(input.model);
    return denied();
  }

  return {
    create,
    findOne,
    findMany,
    update,
    delete: remove,
    deleteMany,
    consumeOne,
    incrementOne: unsupported,
    updateMany: unsupported,
    count: unsupported,
  };
}

const selections = {
  passkey: Object.keys(keyInput.shape),
  user: [
    'id',
    'locale',
    'timeZone',
    'email',
    'emailVerified',
    'name',
    'image',
    'createdAt',
    'updatedAt',
  ],
  session: ['id', 'userId', 'token', 'expiresAt', 'createdAt', 'updatedAt'],
  verification: [
    'id',
    'identifier',
    'value',
    'expiresAt',
    'createdAt',
    'updatedAt',
  ],
  account: [
    'id',
    'userId',
    'providerId',
    'accountId',
    'createdAt',
    'updatedAt',
  ],
};

function validateRead(input: {
  model: string;
  select?: string[] | undefined;
  join?: Parameters<DBAdapter['findOne']>[0]['join'];
}) {
  const name = model(input.model);
  if (input.select) {
    check(input.select.every((field) => selections[name].includes(field)));
  }
  if (input.join) {
    fields(input.join, name === 'session' ? ['user'] : []);
    if ('user' in input.join) check(input.join.user === true);
  }
}

/**
 * Validate original keys before the factory can discard unknown fields.
 * Every nested transaction reuses the outer transaction and pins its client.
 */
function guard(base: DBAdapter, bound?: Client): DBAdapter {
  async function run<T>(fn: () => Promise<T>): Promise<T> {
    const client = authClient();
    try {
      if (bound !== undefined && bound !== client) denied();
      const result = await fn();
      check(authClient() === client);
      return result;
    } catch {
      failAuthScope();
      throw new Error('auth database operation failed');
    }
  }

  function reject(input: { model: string }): Promise<never> {
    return run(() => {
      model(input.model);
      return denied();
    });
  }

  return {
    ...base,

    create<T extends Record<string, unknown>, R = T>(input: {
      model: string;
      data: Omit<T, 'id'>;
      select?: string[] | undefined;
      forceAllowId?: boolean | undefined;
    }) {
      return run(() => {
        validateRead(input);
        switch (model(input.model)) {
          case 'passkey':
            check(!Object.hasOwn(input.data, 'id'));
            fields(input.data, selections.passkey);
            break;
          case 'session':
            check(!Object.hasOwn(input.data, 'id'));
            fields(input.data, [
              'userId',
              'token',
              'createdAt',
              'updatedAt',
              'expiresAt',
              'ipAddress',
              'userAgent',
            ]);
            break;
          case 'verification':
            fields(input.data, [
              'id',
              'identifier',
              'value',
              'createdAt',
              'updatedAt',
              'expiresAt',
            ]);
            if (Object.hasOwn(input.data, 'id')) {
              check(
                typeof input.data.identifier === 'string' &&
                  input.data.identifier.startsWith(
                    'revoke-unproven-account-access:',
                  ),
              );
            }
            break;
          case 'account':
          case 'user':
            return denied();
        }
        return base.create<T, R>(input);
      });
    },

    findOne<T>(input: Parameters<DBAdapter['findOne']>[0]) {
      return run(() => {
        validateRead(input);
        return base.findOne<T>(input);
      });
    },

    findMany<T>(input: Parameters<DBAdapter['findMany']>[0]) {
      return run(() => {
        validateRead(input);
        return base.findMany<T>(input);
      });
    },

    update<T>(input: Parameters<DBAdapter['update']>[0]) {
      return run(() => {
        switch (model(input.model)) {
          case 'passkey':
            fields(input.update, ['counter']);
            break;
          case 'user':
            fields(input.update, ['emailVerified', 'updatedAt']);
            check(input.update.emailVerified === true);
            break;
          case 'session':
            fields(input.update, ['expiresAt', 'updatedAt']);
            break;
          case 'verification':
          case 'account':
            return denied();
        }
        check(input.where.length > 0);
        return base.update<T>(input);
      });
    },

    delete(input) {
      return run(() => {
        check(model(input.model) !== 'user' && input.where.length > 0);
        return base.delete(input);
      });
    },

    deleteMany(input) {
      return run(() => {
        const name = model(input.model);
        check(
          (name === 'session' || name === 'verification') &&
            input.where.length > 0,
        );
        return base.deleteMany(input);
      });
    },

    consumeOne<T>(input: Parameters<DBAdapter['consumeOne']>[0]) {
      return run(() => {
        check(model(input.model) === 'verification');
        return base.consumeOne<T>(input);
      });
    },

    updateMany: reject,
    incrementOne: reject,
    count: reject,

    transaction(callback) {
      return run(() => callback(guard(base, authClient())));
    },
  };
}

function invalidCode(error: unknown): boolean {
  if (!(error instanceof APIError)) return false;
  const code: unknown = error.body?.code;
  return (
    code === 'INVALID_OTP' ||
    code === 'OTP_EXPIRED' ||
    code === 'TOO_MANY_ATTEMPTS'
  );
}

/**
 * The composition root supplies the real Better Auth constructor with its
 * emailOTP plugin configured for hashed sign-in codes and five attempts,
 * and the passkey plugin for WebAuthn.
 *
 * Keep the resulting auth instance private. Only requestEmailCode and
 * verifyEmailCode enter the OTP flow. Passkeys use their own scoped state.
 * Session lookup and sign-out use independent withAuthScope calls.
 *
 * The transaction starts before acquiring the person lock. The lock serializes
 * issuance, consumption, restoration and first verification across processes.
 * Expected OTP failures return normally inside withAuthScope so their attempt
 * counts commit. All other failures escape and roll back.
 */
export function createAuthAdapter<A extends AuthInstance>(
  deps: Dependencies,
  build: (options: AdapterOptions) => A,
) {
  const flows = new AsyncLocalStorage<Flow>();
  const passkeys = new AsyncLocalStorage<PasskeyFlow>();

  const database: DBAdapterInstance = (options) => {
    const factory = createAdapterFactory({
      config: {
        adapterId: 'tactus',
        supportsDates: false,
        supportsNumericIds: false,
        supportsUUIDs: false,
        supportsBooleans: true,
        debugLogs: false,
        transaction: false,
      },
      adapter: () => storage(deps, flows, passkeys),
    });
    return guard(factory(options));
  };

  const auth = build({
    database,
    verification: { disableCleanup: true },
    advanced: {
      database: { generateId: () => uuidv7(deps.clock) },
    },
  });

  async function execute<T>(
    ctx: Context,
    address: string,
    request: { kind: 'issue' } | { kind: 'verify'; code: string },
    finish: (result: SignInResult, sessionId: string) => Promise<T>,
  ): Promise<T | null> {
    const email = z.email().max(254).parse(address.trim()).toLowerCase();
    if (request.kind === 'verify') {
      check(/^[0-9]{6}$/.test(request.code));
    }

    return withAuthScope(deps, ctx, { kind: 'anonymous' }, async () => {
      const client = authClient();
      const store = authStore(client.rows);
      const person = await store.lockLogin(email);
      if (!person) return null;
      check(person.loginEmail === email);

      const state: Flow = {
        client,
        person,
        email,
        kind: request.kind,
        pluginIdentifier: `sign-in-otp-${email}`,
        storedIdentifier: deps.signInIdentifier(email),
        lockIdentifier: `revoke-unproven-account-access:${person.id}`,
        active: true,
        latest: undefined,
        consumed: undefined,
        restored: false,
        resolved: false,
        reserved: false,
        links: undefined,
        revoked: false,
        promoted: false,
        issued: undefined,
        createdCode: false,
      };

      try {
        const result = await flows.run(state, async () => {
          if (request.kind === 'issue') {
            await auth.api.sendVerificationOTP({
              body: { email, type: 'sign-in' },
            });
            check(state.createdCode);
            return null;
          }

          let result: SignInResult;
          try {
            result = await auth.api.signInEmailOTP({
              body: { email, otp: request.code },
              returnHeaders: true,
            });
          } catch (error) {
            if (!invalidCode(error)) throw error;

            check(
              !state.resolved &&
                !state.reserved &&
                !state.promoted &&
                !state.revoked &&
                state.links === undefined &&
                state.issued === undefined,
            );

            if (
              error instanceof APIError &&
              error.body?.code === 'OTP_EXPIRED'
            ) {
              await store.deleteVerifications(state.storedIdentifier);
            }

            // Better Auth has already restored a wrong guess with its
            // incremented attempt count, or consumed an exhausted record.
            return null;
          }

          const issued = required(state.issued);
          check(
            state.consumed !== undefined &&
              !state.restored &&
              state.resolved &&
              !state.reserved &&
              issued.personId === person.id &&
              issued.token === result.response.token &&
              result.response.user.id === person.id &&
              result.response.user.email === email &&
              result.response.user.emailVerified &&
              (person.emailVerified ||
                (state.promoted && state.revoked && state.links?.size === 0)),
          );

          return result;
        });
        return result === null
          ? null
          : await finish(result, required(state.issued).id);
      } finally {
        state.active = false;
      }
    });
  }

  return {
    database,

    runPasskey<T>(
      action: PasskeyAction,
      work: (state: Readonly<PasskeyFlow>) => Promise<T>,
    ) {
      const state: PasskeyFlow = { action, client: authClient() };
      return passkeys.run(state, () => work(state));
    },

    async requestEmailCode(ctx: Context, email: string): Promise<void> {
      await execute(ctx, email, { kind: 'issue' }, () => Promise.resolve());
    },

    verifyEmailCode<T>(
      ctx: Context,
      email: string,
      code: string,
      finish: (result: SignInResult, sessionId: string) => Promise<T>,
    ) {
      return execute(ctx, email, { kind: 'verify', code }, finish);
    },

    // Only the composition root wraps the approved endpoints.
    auth,
  };
}
