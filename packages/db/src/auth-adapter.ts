import type { Pool } from 'pg';
import { drizzle as nodePostgres } from 'drizzle-orm/node-postgres';
import { and, desc, eq, inArray, isNotNull, lte, ne } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pg-proxy';
import {
  authAccount,
  authPasskey,
  authSession,
  authVerification,
  person,
} from './schema/index.ts';

/** Worker-only lookup, independent of the request-side auth transaction. */
export async function existingLoginEmails(
  pool: Pool,
  emails: readonly string[],
) {
  const rows = await nodePostgres({ client: pool })
    .select({ loginEmail: person.loginEmail })
    .from(person)
    .where(inArray(person.loginEmail, [...emails]));
  return new Set(rows.map((row) => row.loginEmail));
}

type Rows = (text: string, values: unknown[]) => Promise<unknown[][]>;

const identity = {
  id: person.id,
  loginEmail: person.loginEmail,
  emailVerified: person.emailVerified,
  locale: person.locale,
  timeZone: person.timeZone,
  givenName: person.givenName,
  familyName: person.familyName,
  preferredName: person.preferredName,
};

type Verification = typeof authVerification.$inferInsert;
type Session = typeof authSession.$inferInsert;

/** The caller supplies a transaction-bound, revocable query capability. */
export function authStore(rows: Rows) {
  const db = drizzle(async (text, values) => ({
    rows: await rows(text, values),
  }));

  return {
    async lockLogin(email: string) {
      const [row] = await db
        .select(identity)
        .from(person)
        .where(eq(person.loginEmail, email))
        .for('update');
      return row;
    },

    async personById(id: string) {
      const [row] = await db
        .select(identity)
        .from(person)
        .where(eq(person.id, id));
      return row;
    },

    async verifyPerson(id: string, email: string) {
      const [row] = await db
        .update(person)
        .set({ emailVerified: true })
        .where(
          and(
            eq(person.id, id),
            eq(person.loginEmail, email),
            eq(person.emailVerified, false),
          ),
        )
        .returning(identity);
      return row;
    },

    async accounts(personId: string) {
      return await db
        .select()
        .from(authAccount)
        .where(eq(authAccount.personId, personId))
        .for('update');
    },

    async deleteAccount(personId: string, id: string) {
      return await db
        .delete(authAccount)
        .where(and(eq(authAccount.personId, personId), eq(authAccount.id, id)))
        .returning({ id: authAccount.id });
    },

    async passkeys(personId: string) {
      return db
        .select()
        .from(authPasskey)
        .where(eq(authPasskey.personId, personId))
        .orderBy(authPasskey.id);
    },

    async lockPasskey(personId: string, id: string) {
      const [row] = await db
        .select()
        .from(authPasskey)
        .where(and(eq(authPasskey.personId, personId), eq(authPasskey.id, id)))
        .for('update');
      return row;
    },

    async lockCredential(credentialID: string) {
      // Serialize assertions against the same counter and concurrent removal.
      const [row] = await db
        .select({ key: authPasskey })
        .from(authPasskey)
        .innerJoin(person, eq(authPasskey.personId, person.id))
        .where(
          and(
            eq(authPasskey.credentialID, credentialID),
            isNotNull(person.loginEmail),
            eq(person.emailVerified, true),
          ),
        )
        .for('update');
      return row?.key;
    },

    async createPasskey(data: typeof authPasskey.$inferInsert) {
      const [row] = await db
        .insert(authPasskey)
        .values(data)
        .onConflictDoNothing({ target: authPasskey.credentialID })
        .returning();
      return row;
    },

    async updateCounter(personId: string, id: string, counter: number) {
      const [row] = await db
        .update(authPasskey)
        .set({ counter })
        .where(and(eq(authPasskey.personId, personId), eq(authPasskey.id, id)))
        .returning();
      return row;
    },

    async deletePasskey(personId: string, id: string) {
      return db
        .delete(authPasskey)
        .where(and(eq(authPasskey.personId, personId), eq(authPasskey.id, id)))
        .returning({ id: authPasskey.id });
    },

    async session(token: string) {
      const [row] = await db
        .select({ session: authSession, person: identity })
        .from(authSession)
        .innerJoin(person, eq(person.id, authSession.personId))
        .where(
          and(eq(authSession.token, token), eq(person.emailVerified, true)),
        );
      return row;
    },

    async sessions(personId: string) {
      return await db
        .select()
        .from(authSession)
        .where(eq(authSession.personId, personId));
    },

    async createSession(data: Session) {
      const [row] = await db.insert(authSession).values(data).returning();
      return row;
    },

    async refreshSession(
      token: string,
      data: Pick<Session, 'expiresAt' | 'updatedAt'>,
    ) {
      const [row] = await db
        .update(authSession)
        .set(data)
        .where(eq(authSession.token, token))
        .returning();
      return row;
    },

    async deleteSession(token: string, personId: string | undefined) {
      return await db
        .delete(authSession)
        .where(
          and(
            eq(authSession.token, token),
            personId === undefined
              ? undefined
              : eq(authSession.personId, personId),
          ),
        )
        .returning({ id: authSession.id });
    },

    async revokeSessions(personId: string) {
      return await db
        .delete(authSession)
        .where(eq(authSession.personId, personId))
        .returning({ id: authSession.id });
    },

    async latest(identifier: string) {
      const [row] = await db
        .select()
        .from(authVerification)
        .where(eq(authVerification.identifier, identifier))
        .orderBy(desc(authVerification.createdAt), desc(authVerification.id))
        .limit(1)
        .for('update');
      return row;
    },

    async createVerification(data: Verification) {
      const [row] = await db.insert(authVerification).values(data).returning();
      return row;
    },

    async deleteVerifications(identifier: string) {
      return await db
        .delete(authVerification)
        .where(eq(authVerification.identifier, identifier))
        .returning({ id: authVerification.id });
    },

    async deleteOlder(
      identifier: string,
      id: string,
      createdAt: Verification['createdAt'],
    ) {
      return await db
        .delete(authVerification)
        .where(
          and(
            eq(authVerification.identifier, identifier),
            ne(authVerification.id, id),
            lte(authVerification.createdAt, createdAt),
          ),
        )
        .returning({ id: authVerification.id });
    },

    async consume(identifier: string, id: string) {
      const [row] = await db
        .delete(authVerification)
        .where(
          and(
            eq(authVerification.identifier, identifier),
            eq(authVerification.id, id),
          ),
        )
        .returning();
      return row;
    },
  };
}
