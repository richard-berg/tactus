import { createRule, globalUses } from '../utils.ts';

export default createRule({
  name: 'no-date',
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow the global Date (value or type); use Temporal.',
    },
    schema: [],
    messages: {
      date: 'Use Temporal instead of Date (ADR-025). Only the adapters listed in DATE_ADAPTERS in eslint.config.js may convert to or from Date.',
    },
  },
  defaultOptions: [],
  create(context) {
    return {
      Program() {
        for (const { node } of globalUses(context, ['Date'])) {
          context.report({ node, messageId: 'date' });
        }
      },
    };
  },
});
