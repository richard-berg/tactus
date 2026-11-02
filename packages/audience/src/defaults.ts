import type { AudienceExpression, Expr } from '@tactus/domain';

export function applyTimeDefaults(
  expr: AudienceExpression,
): AudienceExpression {
  function visit(node: Expr, history: boolean): Expr {
    switch (node.kind) {
      case 'and':
      case 'or':
        return { ...node, of: node.of.map((child) => visit(child, history)) };
      case 'not':
        return { ...node, of: visit(node.of, history) };
      case 'performed':
        return node.where
          ? { ...node, where: visit(node.where, true) }
          : { ...node };
      case 'inSection':
      case 'inGroup':
      case 'holdsPosition':
      case 'hasRole':
      case 'roster':
        return { ...node, at: node.at ?? { kind: history ? 'atFact' : 'now' } };
      default:
        return { ...node };
    }
  }
  return { version: 1, root: visit(expr.root, false) };
}
