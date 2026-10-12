import { ASTUtils, AST_NODE_TYPES } from '@typescript-eslint/utils';
import type { TSESTree } from '@typescript-eslint/utils';
import {
  createRule,
  destructuredKeys,
  globalUses,
  isGlobalMember,
} from '../utils.ts';

function isTemporal(node: TSESTree.Node): boolean {
  // By name, not scope: the Temporal polyfill is an import, not a global.
  return (
    (node.type === AST_NODE_TYPES.Identifier && node.name === 'Temporal') ||
    isGlobalMember(node, 'Temporal')
  );
}

export default createRule({
  name: 'no-system-clock',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow reading the system clock; get the time from the injected Clock.',
    },
    schema: [],
    messages: {
      systemClock:
        '{{api}} reads the system clock. Get the current time from the injected Clock (packages/clock) so time travel and tests work (ADR-024).',
    },
  },
  defaultOptions: [],
  create(context) {
    const report = (node: TSESTree.Node, api: string): void => {
      context.report({ node, messageId: 'systemClock', data: { api } });
    };
    return {
      Program() {
        for (const { node } of globalUses(context, ['Date'])) {
          const parent = node.parent;
          if (
            parent.type === AST_NODE_TYPES.MemberExpression &&
            parent.object === node &&
            ASTUtils.getPropertyName(parent) === 'now'
          ) {
            report(parent, 'Date.now');
          } else if (
            parent.type === AST_NODE_TYPES.NewExpression &&
            parent.callee === node &&
            parent.arguments.length === 0
          ) {
            report(parent, 'new Date()');
          } else if (
            parent.type === AST_NODE_TYPES.CallExpression &&
            parent.callee === node
          ) {
            report(parent, 'Date()');
          }
          for (const key of destructuredKeys(node)) {
            if (key.name === 'now') report(key.node, 'Date.now');
          }
        }
      },
      MemberExpression(node) {
        if (
          isTemporal(node.object) &&
          ASTUtils.getPropertyName(node) === 'Now'
        ) {
          report(node, 'Temporal.Now');
        }
      },
      VariableDeclarator(node) {
        if (node.init === null || !isTemporal(node.init)) return;
        for (const key of destructuredKeys(node.init)) {
          if (key.name === 'Now') report(key.node, 'Temporal.Now');
        }
      },
    };
  },
});
