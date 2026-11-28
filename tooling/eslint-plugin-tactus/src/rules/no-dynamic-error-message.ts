import { AST_NODE_TYPES } from '@typescript-eslint/utils';
import { TSESLint } from '@typescript-eslint/utils';
import type { TSESTree } from '@typescript-eslint/utils';
import { createRule } from '../utils.ts';

/** Constructors whose call sites are checked: the built-ins, node:assert's, and AppError (#104). */
const CHECKED_CONSTRUCTORS = new Set([
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'ReferenceError',
  'EvalError',
  'URIError',
  'AggregateError',
  'SuppressedError',
  'AssertionError',
  'AppError',
]);

/** Where the message is, for constructors that don't take it first. */
const MESSAGE_INDEX: Readonly<Record<string, number>> = {
  AggregateError: 1,
  SuppressedError: 2,
};

const ERROR_LIKE = /Error$/;

type Scope = TSESLint.Scope.Scope;
type Variable = TSESLint.Scope.Variable;
type ClassNode = TSESTree.ClassDeclaration | TSESTree.ClassExpression;

/** `X` or `a.b.X` (not computed): the name `X`, or null. */
function calleeName(node: TSESTree.Node): string | null {
  if (node.type === AST_NODE_TYPES.Identifier) return node.name;
  if (
    node.type === AST_NODE_TYPES.MemberExpression &&
    !node.computed &&
    node.property.type === AST_NODE_TYPES.Identifier
  ) {
    return node.property.name;
  }
  return null;
}

function findVariable(scope: Scope | null, name: string): Variable | null {
  for (let s = scope; s; s = s.upper) {
    const variable = s.set.get(name);
    if (variable) return variable;
  }
  return null;
}

function messageIndex(name: string): number {
  return MESSAGE_INDEX[name] ?? 0;
}

function enclosingClass(node: TSESTree.Node): ClassNode | null {
  for (let n: TSESTree.Node | undefined = node.parent; n; n = n.parent) {
    if (
      n.type === AST_NODE_TYPES.ClassDeclaration ||
      n.type === AST_NODE_TYPES.ClassExpression
    ) {
      return n;
    }
  }
  return null;
}

/** The constructor function that `node` is directly inside, if any. */
function enclosingConstructor(
  node: TSESTree.Node,
): TSESTree.FunctionExpression | null {
  for (let n: TSESTree.Node | undefined = node.parent; n; n = n.parent) {
    if (
      n.type === AST_NODE_TYPES.FunctionExpression &&
      n.parent.type === AST_NODE_TYPES.MethodDefinition &&
      n.parent.kind === 'constructor'
    ) {
      return n;
    }
    if (
      n.type === AST_NODE_TYPES.FunctionExpression ||
      n.type === AST_NODE_TYPES.FunctionDeclaration ||
      n.type === AST_NODE_TYPES.ArrowFunctionExpression
    ) {
      return null;
    }
  }
  return null;
}

function hasStringOperand(node: TSESTree.Node): boolean {
  if (node.type === AST_NODE_TYPES.Literal)
    return typeof node.value === 'string';
  if (node.type === AST_NODE_TYPES.TemplateLiteral) return true;
  if (node.type === AST_NODE_TYPES.BinaryExpression && node.operator === '+') {
    return hasStringOperand(node.left) || hasStringOperand(node.right);
  }
  return false;
}

export default createRule({
  name: 'no-dynamic-error-message',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require literal Error messages, so values go in properties where redaction can see them.',
    },
    schema: [],
    messages: {
      dynamic:
        'Error messages must be string literals; put values in properties (AppError `details`), where redaction can see them (ADR-017, #104).',
      noConstructor:
        'A class that extends an Error must declare a constructor that calls super() with a literal message, unless it extends AppError (#104).',
    },
  },
  create(context) {
    const { sourceCode } = context;

    /** A literal, a template with no expressions, a const bound to one, or a conditional of two. */
    function isAllowed(
      node: TSESTree.Node,
      seen: Set<TSESTree.Node> = new Set(),
    ): boolean {
      if (seen.has(node)) return false;
      seen.add(node);
      switch (node.type) {
        case AST_NODE_TYPES.Literal:
          return !('regex' in node);
        case AST_NODE_TYPES.TemplateLiteral:
          return node.expressions.length === 0;
        case AST_NODE_TYPES.ConditionalExpression:
          return (
            isAllowed(node.consequent, seen) && isAllowed(node.alternate, seen)
          );
        case AST_NODE_TYPES.TSAsExpression:
        case AST_NODE_TYPES.TSSatisfiesExpression:
          return isAllowed(node.expression, seen);
        case AST_NODE_TYPES.Identifier: {
          const variable = findVariable(sourceCode.getScope(node), node.name);
          const [def, ...rest] = variable?.defs ?? [];
          if (
            !def ||
            rest.length > 0 ||
            def.type !== TSESLint.Scope.DefinitionType.Variable
          )
            return false;
          const declarator = def.node;
          return (
            def.parent.kind === 'const' &&
            declarator.id.type === AST_NODE_TYPES.Identifier &&
            declarator.init !== null &&
            isAllowed(declarator.init, seen)
          );
        }
        default:
          return false;
      }
    }

    /** An argument at the message position: absent, allowed, or an object literal whose `message` is. */
    function checkMessage(
      arg: TSESTree.CallExpressionArgument | undefined,
      objectMessage: boolean,
    ): void {
      if (!arg) return;
      if (objectMessage && arg.type === AST_NODE_TYPES.ObjectExpression) {
        for (const prop of arg.properties) {
          if (prop.type === AST_NODE_TYPES.SpreadElement) {
            context.report({ node: prop, messageId: 'dynamic' });
            continue;
          }
          const key =
            !prop.computed && prop.key.type === AST_NODE_TYPES.Identifier
              ? prop.key.name
              : prop.key.type === AST_NODE_TYPES.Literal
                ? String(prop.key.value)
                : null;
          if (key === 'message' && !isAllowed(prop.value)) {
            context.report({ node: prop.value, messageId: 'dynamic' });
          }
        }
        return;
      }
      if (arg.type === AST_NODE_TYPES.SpreadElement || !isAllowed(arg)) {
        context.report({ node: arg, messageId: 'dynamic' });
      }
    }

    function checkConstructorCall(
      node: TSESTree.NewExpression | TSESTree.CallExpression,
    ): void {
      const name = calleeName(node.callee);
      if (name === null || !CHECKED_CONSTRUCTORS.has(name)) return;
      // Any spread before the message position hides where the message is.
      const index = messageIndex(name);
      const spread = node.arguments
        .slice(0, index + 1)
        .find((arg) => arg.type === AST_NODE_TYPES.SpreadElement);
      if (spread) {
        context.report({ node: spread, messageId: 'dynamic' });
        return;
      }
      checkMessage(node.arguments[index], true);
    }

    /** `super(param)` passing a constructor parameter that is never reassigned. */
    function isPassThrough(arg: TSESTree.Node, call: TSESTree.Node): boolean {
      if (arg.type !== AST_NODE_TYPES.Identifier) return false;
      const ctor = enclosingConstructor(call);
      if (!ctor) return false;
      const variable = findVariable(sourceCode.getScope(arg), arg.name);
      const [def, ...rest] = variable?.defs ?? [];
      return (
        variable !== null &&
        def !== undefined &&
        rest.length === 0 &&
        def.type === TSESLint.Scope.DefinitionType.Parameter &&
        def.node === ctor &&
        variable.references.every((ref) => !ref.isWrite())
      );
    }

    return {
      NewExpression: checkConstructorCall,
      CallExpression(node) {
        if (node.callee.type !== AST_NODE_TYPES.Super) {
          checkConstructorCall(node);
          return;
        }
        const cls = enclosingClass(node);
        const base = cls?.superClass ? calleeName(cls.superClass) : null;
        if (!cls || base === null || !ERROR_LIKE.test(base)) return;
        const index = messageIndex(base);
        const arg = node.arguments[index];
        if (!arg) return;
        const passThroughAllowed =
          base === 'AppError' || cls.id?.name === 'AppError';
        if (
          arg.type !== AST_NODE_TYPES.SpreadElement &&
          passThroughAllowed &&
          isPassThrough(arg, node)
        ) {
          return;
        }
        checkMessage(arg, base === 'AssertionError');
      },
      'ClassDeclaration, ClassExpression'(node: ClassNode) {
        const base = node.superClass ? calleeName(node.superClass) : null;
        if (base === null || !ERROR_LIKE.test(base) || base === 'AppError') {
          return;
        }
        if (node.abstract) return;
        const hasConstructor = node.body.body.some(
          (member) =>
            member.type === AST_NODE_TYPES.MethodDefinition &&
            member.kind === 'constructor',
        );
        if (!hasConstructor) {
          context.report({ node: node.id ?? node, messageId: 'noConstructor' });
        }
      },
      ThrowStatement(node) {
        const arg = node.argument;
        if (
          (arg.type === AST_NODE_TYPES.TemplateLiteral &&
            arg.expressions.length > 0) ||
          (arg.type === AST_NODE_TYPES.BinaryExpression &&
            arg.operator === '+' &&
            hasStringOperand(arg))
        ) {
          context.report({ node: arg, messageId: 'dynamic' });
        }
      },
    };
  },
});
