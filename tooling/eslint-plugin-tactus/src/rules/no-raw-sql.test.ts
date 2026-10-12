import { runRule } from '../rule-tester.ts';
import rule from './no-raw-sql.ts';

const error = { messageId: 'rawSql' };

runRule('no-raw-sql', rule, {
  valid: [
    'db.execute(sql`select * from member where id = ${id}`);',
    'sql.identifier(column);',
    'sql.join(parts, sql`, `);',
    'knex.raw;',
    'String.raw`x`;',
    "import { sql as s } from 'drizzle-orm'; s.identifier(name);",
  ],
  invalid: [
    { code: 'sql.raw(text);', errors: [error] },
    { code: "sql['raw'](text);", errors: [error] },
    { code: 'const r = sql.raw;', errors: [error] },
    { code: 'const { raw } = sql;', errors: [error] },
    {
      code: "import { sql } from 'drizzle-orm'; sql.raw(text);",
      errors: [error],
    },
    {
      code: "import { sql as q } from 'drizzle-orm'; q.raw(text);",
      errors: [error],
    },
    {
      code: "import { sql as q } from 'drizzle-orm/sql'; q.raw(text);",
      errors: [error],
    },
  ],
});
