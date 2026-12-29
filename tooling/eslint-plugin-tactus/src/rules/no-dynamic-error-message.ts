import {
  AST_NODE_TYPES,
  ASTUtils,
  ESLintUtils,
} from '@typescript-eslint/utils';
import { TSESLint } from '@typescript-eslint/utils';
import type { TSESTree } from '@typescript-eslint/utils';
import { resolve } from 'node:path';
import ts from 'typescript';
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

const GENERIC_KEYS = new Set(['value', 'input', 'message', 'text', 'data']);
const SENTRY_SCRUB = resolve(
  import.meta.dirname,
  '../../../../packages/observability/src/sentry-scrub.ts',
);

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

function unwrap(node: TSESTree.Node): TSESTree.Node {
  while (
    node.type === AST_NODE_TYPES.TSAsExpression ||
    node.type === AST_NODE_TYPES.TSTypeAssertion ||
    node.type === AST_NODE_TYPES.TSSatisfiesExpression ||
    node.type === AST_NODE_TYPES.TSNonNullExpression
  ) {
    node = node.expression;
  }
  return node;
}

function isTypeReference(type: ts.Type): type is ts.TypeReference {
  return (
    'objectFlags' in type &&
    typeof type.objectFlags === 'number' &&
    (type.objectFlags & ts.ObjectFlags.Reference) !== 0
  );
}

/** Look for the standard library's Error in the ancestry. Structural assignability
 * alone would also accept a plain object with name and message properties. */
function isCause(program: ts.Program, type: ts.Type): boolean {
  if (type.isUnion()) return type.types.every((t) => isCause(program, t));
  if (type.isIntersection()) return type.types.some((t) => isCause(program, t));
  if (type.flags & ts.TypeFlags.TypeParameter) {
    const constraint = type.getConstraint();
    return !!constraint && isCause(program, constraint);
  }
  if (type.flags & ts.TypeFlags.Undefined) return true;
  const symbol = type.getSymbol();
  if (
    symbol?.name === 'Error' &&
    symbol.declarations?.some((d) =>
      program.isSourceFileDefaultLibrary(d.getSourceFile()),
    )
  )
    return true;
  // Instantiated generics such as AppError<'inner'> expose bases on their target.
  const target = isTypeReference(type) ? type.target : type;
  return target.getBaseTypes()?.some((t) => isCause(program, t)) ?? false;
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
      cause:
        'Use an Error as the cause. Narrow a caught value with instanceof Error or omit the cause.',
      generic:
        'Use the source field name in AppError details so redaction can recognize it.',
      noConstructor:
        'A class that extends an Error must declare a constructor that calls super() with a literal message, unless it extends AppError (#104).',
    },
  },
  create(context) {
    const { sourceCode } = context;
    const typed = sourceCode.parserServices?.program
      ? ESLintUtils.getParserServices(context)
      : undefined;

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

    function keyOf(node: TSESTree.Property | TSESTree.MemberExpression) {
      const key = ASTUtils.getPropertyName(node, sourceCode.getScope(node));
      if (key !== null || !node.computed) return key;
      const expression =
        node.type === AST_NODE_TYPES.Property ? node.key : node.property;
      const type = typed?.getTypeAtLocation(expression);
      return type?.isStringLiteral() ? type.value : null;
    }

    function checkWrite(key: string | null, value: TSESTree.Node) {
      if ((key === 'message' || key === 'stack') && !isAllowed(value)) {
        context.report({ node: value, messageId: 'dynamic' });
      }
    }

    // Only the existing top-level scrub function's own guarded redaction.
    function isSentryWrite(node: TSESTree.AssignmentExpression) {
      if (context.physicalFilename !== SENTRY_SCRUB) return false;
      const guard = node.parent.parent;
      return (
        node.parent.type === AST_NODE_TYPES.ExpressionStatement &&
        guard?.type === AST_NODE_TYPES.IfStatement &&
        guard.consequent === node.parent &&
        sourceCode.getText(guard.test) === 'out.message !== undefined' &&
        guard.parent.type === AST_NODE_TYPES.BlockStatement &&
        guard.parent.parent.type === AST_NODE_TYPES.FunctionDeclaration &&
        guard.parent.parent.id?.name === 'scrub' &&
        guard.parent.parent.parent.type === AST_NODE_TYPES.Program &&
        sourceCode.getText(node) === 'out.message = safe(out.message, policy)'
      );
    }

    function checkAssign(node: TSESTree.CallExpression) {
      const callee = node.callee;
      if (
        callee.type !== AST_NODE_TYPES.MemberExpression ||
        calleeName(callee.object) !== 'Object' ||
        keyOf(callee) !== 'assign'
      )
        return;
      for (const source of node.arguments.slice(1)) {
        const literal = unwrap(source);
        if (literal.type !== AST_NODE_TYPES.ObjectExpression) continue;
        for (const prop of literal.properties) {
          if (prop.type === AST_NODE_TYPES.Property)
            checkWrite(keyOf(prop), prop.value);
        }
      }
    }

    // TypeScript can collapse a conditional with an Error-shaped object to Error.
    function isAllowedCause(value: TSESTree.Node): boolean {
      const node = unwrap(value);
      if (node.type === AST_NODE_TYPES.ConditionalExpression) {
        return (
          isAllowedCause(node.consequent) && isAllowedCause(node.alternate)
        );
      }
      const services = ESLintUtils.getParserServices(context);
      return isCause(services.program, services.getTypeAtLocation(node));
    }

    /** Inspect literals at their source, including shorthand and spread properties.
     * For indirect options use the checker at the call site, after control flow narrowing. */
    function checkOptions(
      arg: TSESTree.Node,
      app: boolean,
      details = false,
    ): void {
      const node = unwrap(arg);
      if (node.type === AST_NODE_TYPES.ConditionalExpression) {
        checkOptions(node.consequent, app, details);
        checkOptions(node.alternate, app, details);
        return;
      }
      if (node.type === AST_NODE_TYPES.ObjectExpression) {
        for (const prop of node.properties) {
          if (prop.type === AST_NODE_TYPES.SpreadElement) {
            checkOptions(prop.argument, app, details);
            continue;
          }
          const key = keyOf(prop);
          if (details) {
            if (key && GENERIC_KEYS.has(key))
              context.report({ node: prop.key, messageId: 'generic' });
          } else if (key === 'cause') {
            if (!isAllowedCause(prop.value)) {
              context.report({ node: prop.value, messageId: 'cause' });
            }
          } else if (app && key === 'details') {
            checkOptions(prop.value, app, true);
          }
        }
        return;
      }
      const services = ESLintUtils.getParserServices(context);
      const checker = services.program.getTypeChecker();
      const location = services.esTreeNodeToTSNodeMap.get(node);
      function inspect(type: ts.Type, inDetails: boolean): void {
        if (type.isUnion()) {
          for (const member of type.types) inspect(member, inDetails);
          return;
        }
        if (inDetails) {
          for (const key of GENERIC_KEYS) {
            if (type.getProperty(key))
              context.report({ node, messageId: 'generic' });
          }
          return;
        }
        const cause = type.getProperty('cause');
        if (
          type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) ||
          (cause &&
            !isCause(
              services.program,
              checker.getTypeOfSymbolAtLocation(cause, location),
            ))
        ) {
          context.report({ node, messageId: 'cause' });
        }
        const metadata = app && type.getProperty('details');
        if (metadata)
          inspect(checker.getTypeOfSymbolAtLocation(metadata, location), true);
      }
      inspect(services.getTypeAtLocation(node), details);
    }

    /** A subclass without its own constructor inherits AppError's options.
     * A subclass with an unrelated signature is checked at its super() instead. */
    function checkInheritedOptions(
      node: TSESTree.NewExpression | TSESTree.CallExpression,
    ) {
      const first = node.arguments[0];
      if (!node.arguments[1] && first?.type !== AST_NODE_TYPES.SpreadElement)
        return;
      const declaration = typed?.getResolvedSignature(node)?.declaration;
      if (
        !declaration ||
        !ts.isConstructorDeclaration(declaration) ||
        declaration.parent.name?.text !== 'AppError'
      )
        return;
      if (first?.type === AST_NODE_TYPES.SpreadElement) {
        context.report({ node: first, messageId: 'cause' });
        return;
      }
      checkErrorOptions('AppError', node.arguments);
    }

    function checkErrorOptions(
      name: string,
      args: TSESTree.CallExpressionArgument[],
    ) {
      if (
        !CHECKED_CONSTRUCTORS.has(name) ||
        name === 'AssertionError' ||
        name === 'SuppressedError'
      )
        return;
      const options = args[messageIndex(name) + 1];
      if (!options) return;
      if (options.type === AST_NODE_TYPES.SpreadElement) {
        context.report({ node: options, messageId: 'cause' });
        return;
      }
      checkOptions(options, name === 'AppError');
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
          const key = keyOf(prop);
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
      if (name === null || !CHECKED_CONSTRUCTORS.has(name)) {
        if (node.type === AST_NODE_TYPES.NewExpression)
          checkInheritedOptions(node);
        return;
      }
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
      checkErrorOptions(name, node.arguments);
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
      AssignmentExpression(node) {
        if (
          node.operator === '=' &&
          node.left.type === AST_NODE_TYPES.MemberExpression &&
          !isSentryWrite(node)
        ) {
          checkWrite(keyOf(node.left), node.right);
        }
      },
      CallExpression(node) {
        if (node.callee.type !== AST_NODE_TYPES.Super) {
          checkAssign(node);
          checkConstructorCall(node);
          return;
        }
        const cls = enclosingClass(node);
        const base = cls?.superClass ? calleeName(cls.superClass) : null;
        if (base === null || !CHECKED_CONSTRUCTORS.has(base))
          checkInheritedOptions(node);
        if (!cls || base === null || !ERROR_LIKE.test(base)) return;
        const index = messageIndex(base);
        const arg = node.arguments[index];
        if (!arg) return;
        checkErrorOptions(base, node.arguments);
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
