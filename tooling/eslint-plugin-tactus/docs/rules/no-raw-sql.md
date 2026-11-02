# `tactus/no-raw-sql`

Disallows Drizzle's `sql.raw()`.

## Why

[ADR-021](../../../../docs/technical-design.md#adr-021-security-prevent-app-server-compromise) requires every query to use bound parameters. `sql.raw()` splices its argument into the query text unescaped, so any user-controlled value that reaches it is a SQL injection.

This rule is defense in depth. It doesn't replace review.

## What it flags

`.raw` on `sql`, or on any local name for the `sql` export of `drizzle-orm`: calls, `sql['raw']`, passing `sql.raw` as a value, and `const { raw } = sql`.

## What to use instead

- Values: the `sql` tagged template, which sends each `${value}` as a bound parameter.

  ```ts
  // Bad
  db.execute(sql.raw(`select * from member where email = '${email}'`));

  // Good
  db.execute(sql`select * from member where email = ${email}`);
  ```

- Column or table names: `sql.identifier(name)`, which quotes the name. Pick the name from a fixed list; don't take it from input.
- Composing fragments: ``sql.join(fragments, sql`, `)``.

## Exceptions

None. The audience compiler uses the same parameter-binding templates as every other package; #38 removed its unused exemption with operator approval.
