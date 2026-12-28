import {
  ASTUtils,
  AST_NODE_TYPES,
  ESLintUtils,
} from '@typescript-eslint/utils';
import type { TSESLint, TSESTree } from '@typescript-eslint/utils';

const ruleCreator = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/tactus-project/tactus/blob/main/tooling/eslint-plugin-tactus/docs/rules/${name}.md`,
);

/** Most hard rules take no options, so `Options` defaults to `[]` and they declare no `defaultOptions`. */
export const createRule = <
  MessageIds extends string,
  Options extends readonly unknown[] = [],
>(
  rule: Readonly<ESLintUtils.RuleWithMetaAndName<Options, MessageIds>>,
) => ruleCreator<Options, MessageIds>(rule);

type Context = Readonly<TSESLint.RuleContext<string, readonly unknown[]>>;

const GLOBAL_OBJECTS = ['globalThis', 'window', 'self', 'global'];

/** References to an unshadowed global, from either the parser's lib globals or unresolved names. */
function globalReferences(
  context: Context,
  name: string,
): TSESTree.Identifier[] {
  const scope = context.sourceCode.scopeManager?.globalScope;
  if (!scope) return [];
  const variable = scope.set.get(name);
  const declared = variable !== undefined && variable.defs.length > 0;
  const refs = [
    ...(declared ? [] : (variable?.references ?? [])),
    ...scope.through.filter((ref) => ref.identifier.name === name),
  ];
  return [...new Set(refs.map((ref) => ref.identifier as TSESTree.Identifier))];
}

/** Every expression that denotes one of these globals: `Date` or `globalThis.Date`, and so on. */
export function globalUses(
  context: Context,
  names: readonly string[],
): { node: TSESTree.Identifier | TSESTree.MemberExpression; name: string }[] {
  const uses: {
    node: TSESTree.Identifier | TSESTree.MemberExpression;
    name: string;
  }[] = [];
  for (const name of names) {
    for (const node of globalReferences(context, name))
      uses.push({ node, name });
  }
  for (const objectName of GLOBAL_OBJECTS) {
    for (const id of globalReferences(context, objectName)) {
      const parent = id.parent;
      if (
        parent.type !== AST_NODE_TYPES.MemberExpression ||
        parent.object !== id
      )
        continue;
      const name = ASTUtils.getPropertyName(parent);
      if (name !== null && names.includes(name))
        uses.push({ node: parent, name });
    }
  }
  return uses;
}

/** Whether `node` is `globalThis.<name>` (or window/self/global). */
export function isGlobalMember(node: TSESTree.Node, name: string): boolean {
  return (
    node.type === AST_NODE_TYPES.MemberExpression &&
    node.object.type === AST_NODE_TYPES.Identifier &&
    GLOBAL_OBJECTS.includes(node.object.name) &&
    ASTUtils.getPropertyName(node) === name
  );
}

/** Keys pulled out by `const { a, b } = <init>`, if `init` is the destructured value. */
export function destructuredKeys(
  init: TSESTree.Node,
): { node: TSESTree.Node; name: string }[] {
  const parent = init.parent;
  if (
    parent?.type !== AST_NODE_TYPES.VariableDeclarator ||
    parent.init !== init ||
    parent.id.type !== AST_NODE_TYPES.ObjectPattern
  ) {
    return [];
  }
  return parent.id.properties.flatMap((prop) => {
    if (prop.type !== AST_NODE_TYPES.Property) return [];
    const name = ASTUtils.getPropertyName(prop);
    return name === null ? [] : [{ node: prop, name }];
  });
}
