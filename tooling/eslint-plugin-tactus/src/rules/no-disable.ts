import type { TSESTree } from '@typescript-eslint/utils';
import { createRule } from '../utils.ts';

const DIRECTIVE =
  /^\s*(eslint-disable(?:-next-line|-line)?|eslint)(?=\s|$)([\s\S]*)$/u;
const DESCRIPTION = /\s-{2,}\s/u;

export default createRule({
  name: 'no-disable',
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow inline comments that turn off tactus/* rules.',
    },
    schema: [],
    messages: {
      disable:
        "Don't turn off tactus/* rules inline. If this code is a legitimate exception, add its path to the overrides in eslint.config.js, where the operator reviews it.",
      disableAll:
        'A blanket eslint-disable also turns off the tactus/* rules. Name the rules you mean to disable.',
    },
  },
  defaultOptions: [],
  create(context) {
    const check = (comment: TSESTree.Comment): void => {
      const match = DIRECTIVE.exec(comment.value);
      if (match === null) return;
      const [, kind, rest = ''] = match;
      const body = (rest.split(DESCRIPTION)[0] ?? '').trim();
      const rules = body.split(',').map((rule) => rule.trim());
      if (kind !== 'eslint' && body === '') {
        context.report({ loc: comment.loc, messageId: 'disableAll' });
      } else if (rules.some((rule) => rule.startsWith('tactus/'))) {
        context.report({ loc: comment.loc, messageId: 'disable' });
      }
    };
    return {
      Program() {
        context.sourceCode.getAllComments().forEach(check);
      },
    };
  },
});
