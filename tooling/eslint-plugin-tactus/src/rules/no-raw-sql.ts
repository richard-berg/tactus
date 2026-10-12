import { ASTUtils, AST_NODE_TYPES } from '@typescript-eslint/utils';
import { createRule, destructuredKeys } from '../utils.ts';

export default createRule({
  name: 'no-raw-sql',
  meta: {
    type: 'problem',
    docs: {
      description:
        "Disallow Drizzle's sql.raw() outside the audience compiler.",
    },
    schema: [],
    messages: {
      rawSql:
        'sql.raw() splices unescaped text into a query. Use the sql`...` template, which binds values as parameters, or sql.identifier() for names. Only the audience compiler (packages/audience) emits raw SQL, from a typed syntax tree (ADR-021).',
    },
  },
  defaultOptions: [],
  create(context) {
    // `sql` by name, plus any alias of Drizzle's `sql` export.
    const sqlNames = new Set(['sql']);
    return {
      Program(program) {
        for (const statement of program.body) {
          if (
            statement.type !== AST_NODE_TYPES.ImportDeclaration ||
            !/^drizzle-orm(\/|$)/.test(statement.source.value)
          ) {
            continue;
          }
          for (const spec of statement.specifiers) {
            if (
              spec.type === AST_NODE_TYPES.ImportSpecifier &&
              spec.imported.type === AST_NODE_TYPES.Identifier &&
              spec.imported.name === 'sql'
            ) {
              sqlNames.add(spec.local.name);
            }
          }
        }
      },
      MemberExpression(node) {
        if (
          node.object.type === AST_NODE_TYPES.Identifier &&
          sqlNames.has(node.object.name) &&
          ASTUtils.getPropertyName(node) === 'raw'
        ) {
          context.report({ node, messageId: 'rawSql' });
        }
      },
      VariableDeclarator(node) {
        if (
          node.init?.type !== AST_NODE_TYPES.Identifier ||
          !sqlNames.has(node.init.name)
        )
          return;
        for (const key of destructuredKeys(node.init)) {
          if (key.name === 'raw')
            context.report({ node: key.node, messageId: 'rawSql' });
        }
      },
    };
  },
});
