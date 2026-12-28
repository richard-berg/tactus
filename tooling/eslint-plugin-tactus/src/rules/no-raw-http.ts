import { ASTUtils, AST_NODE_TYPES } from '@typescript-eslint/utils';
import type { TSESTree } from '@typescript-eslint/utils';
import { createRule, destructuredKeys, globalUses } from '../utils.ts';

const GLOBALS = ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource'];
/** Modules whose whole purpose is network I/O. */
const BANNED_MODULES = [
  'undici',
  'axios',
  'got',
  'node-fetch',
  'ky',
  'superagent',
  'needle',
  'request',
  'phin',
  'dgram',
];
/**
 * Vendor SDKs that open their own sockets, past the guard. Only the modules an operator-configured
 * infrastructure endpoint needs may be imported, and `infrastructureModules` lists them (ADR-021).
 */
const NETWORK_SDK =
  /^(@aws-sdk\/|@google-cloud\/|@sentry\/|@opentelemetry\/exporter-|(nodemailer|aws4fetch)(\/|$))/;

/** Node built-ins that are fine to import, except for these client APIs. */
const CLIENT_APIS: Partial<Record<string, readonly string[]>> = {
  http: ['request', 'get'],
  https: ['request', 'get'],
  http2: ['connect'],
  net: ['connect', 'createConnection', 'Socket'],
  tls: ['connect'],
};

/** `node:http` -> `http`, `axios/lib/x` -> `axios`, `@scope/pkg/x` -> `@scope/pkg`. */
function packageName(specifier: string): string {
  const bare = specifier.replace(/^node:/, '');
  const parts = bare.split('/');
  return (bare.startsWith('@') ? parts.slice(0, 2) : parts.slice(0, 1)).join(
    '/',
  );
}

function nameOf(node: TSESTree.Identifier | TSESTree.StringLiteral): string {
  return node.type === AST_NODE_TYPES.Identifier ? node.name : node.value;
}

type Options = [{ infrastructureModules?: string[] }?];
type MessageIds = 'rawHttp' | 'untracked' | 'infrastructureSdk';

export default createRule<MessageIds, Options>({
  name: 'no-raw-http',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow outbound network APIs other than the guarded HTTP client (packages/http-guard).',
    },
    schema: [
      {
        type: 'object',
        properties: {
          infrastructureModules: {
            type: 'array',
            // Exact module specifiers: no globs.
            items: { type: 'string', pattern: '^[^*?!{}\\[\\]()|]+$' },
            uniqueItems: true,
          },
        },
        additionalProperties: false,
      },
    ],
    defaultOptions: [{ infrastructureModules: [] }],
    messages: {
      infrastructureSdk:
        "'{{module}}' opens its own connections, past the guarded HTTP client. It's allowed only for an operator-configured infrastructure endpoint, by adding it to infrastructureModules in eslint.config.js after reviewing the trust boundary (ADR-021).",
      rawHttp:
        '{{api}} makes network requests directly. Use the guarded HTTP client (packages/http-guard), which blocks private, link-local, and metadata-server addresses (ADR-021).',
      untracked:
        "A dynamic import or require of '{{module}}' hides its client APIs from lint. Import it statically, or use the guarded HTTP client (packages/http-guard).",
    },
  },
  create(context) {
    const infrastructure = context.options[0]?.infrastructureModules ?? [];

    const report = (node: TSESTree.Node, api: string): void => {
      context.report({ node, messageId: 'rawHttp', data: { api } });
    };

    /** Checks member access and destructuring on a binding of a whole module (`import * as http`). */
    function checkModuleBinding(
      declaration: TSESTree.Node,
      module: string,
      apis: readonly string[],
    ): void {
      for (const variable of context.sourceCode.getDeclaredVariables(
        declaration,
      )) {
        for (const { identifier } of variable.references) {
          const parent = identifier.parent;
          if (
            parent.type === AST_NODE_TYPES.MemberExpression &&
            parent.object === identifier
          ) {
            const name = ASTUtils.getPropertyName(parent);
            if (name === null || apis.includes(name)) {
              report(parent, `${module}.${name ?? '[computed]'}`);
            }
          }
          for (const key of destructuredKeys(identifier)) {
            if (apis.includes(key.name))
              report(key.node, `${module}.${key.name}`);
          }
        }
      }
    }

    /** Handles a static source; returns the client APIs to check if only some are banned. */
    function checkSource(
      source: TSESTree.Node,
      specifier: string,
    ): readonly string[] | undefined {
      const module = packageName(specifier);
      if (NETWORK_SDK.test(specifier) && !infrastructure.includes(specifier)) {
        context.report({
          node: source,
          messageId: 'infrastructureSdk',
          data: { module: specifier },
        });
        return undefined;
      }
      if (BANNED_MODULES.includes(module)) {
        report(source, `'${specifier}'`);
        return undefined;
      }
      return CLIENT_APIS[module];
    }

    function checkDynamic(node: TSESTree.Node, source: TSESTree.Node): void {
      // Also resolves a template or a concatenation of constants.
      const specifier = ASTUtils.getStringIfConstant(
        source,
        context.sourceCode.getScope(source),
      );
      if (specifier === null) return;
      const apis = checkSource(source, specifier);
      if (apis === undefined) return;
      const module = packageName(specifier);
      const parent = node.parent;
      if (
        parent?.type === AST_NODE_TYPES.VariableDeclarator &&
        parent.init === node
      ) {
        if (parent.id.type === AST_NODE_TYPES.Identifier) {
          checkModuleBinding(parent, module, apis);
          return;
        }
        if (parent.id.type === AST_NODE_TYPES.ObjectPattern) {
          for (const key of destructuredKeys(node)) {
            if (apis.includes(key.name))
              report(key.node, `${module}.${key.name}`);
          }
          return;
        }
      }
      if (
        parent?.type === AST_NODE_TYPES.MemberExpression &&
        parent.object === node
      ) {
        const name = ASTUtils.getPropertyName(parent);
        if (name !== null && !apis.includes(name)) return;
        report(parent, `${module}.${name ?? '[computed]'}`);
        return;
      }
      context.report({
        node,
        messageId: 'untracked',
        data: { module: specifier },
      });
    }

    return {
      Program() {
        for (const { node, name } of globalUses(context, GLOBALS))
          report(node, name);
      },
      ImportDeclaration(node) {
        if (node.importKind === 'type') return;
        const apis = checkSource(node.source, node.source.value);
        if (apis === undefined) return;
        const module = packageName(node.source.value);
        for (const spec of node.specifiers) {
          if (spec.type !== AST_NODE_TYPES.ImportSpecifier) {
            checkModuleBinding(spec, module, apis);
          } else if (
            spec.importKind !== 'type' &&
            apis.includes(nameOf(spec.imported))
          ) {
            report(spec, `${module}.${nameOf(spec.imported)}`);
          }
        }
      },
      ExportAllDeclaration(node) {
        if (node.exportKind === 'type') return;
        if (checkSource(node.source, node.source.value) !== undefined) {
          report(node, `export * from '${node.source.value}'`);
        }
      },
      ExportNamedDeclaration(node) {
        if (node.source === null || node.exportKind === 'type') return;
        const apis = checkSource(node.source, node.source.value);
        if (apis === undefined) return;
        const module = packageName(node.source.value);
        for (const spec of node.specifiers) {
          if (spec.exportKind !== 'type' && apis.includes(nameOf(spec.local))) {
            report(spec, `${module}.${nameOf(spec.local)}`);
          }
        }
      },
      ImportExpression(node) {
        checkDynamic(node, node.source);
      },
      CallExpression(node) {
        const [arg] = node.arguments;
        if (
          node.callee.type === AST_NODE_TYPES.Identifier &&
          node.callee.name === 'require' &&
          node.arguments.length === 1 &&
          arg !== undefined
        ) {
          checkDynamic(node, arg);
        }
      },
    };
  },
});
