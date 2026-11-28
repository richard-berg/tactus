import type { ESLint } from 'eslint';
import noDate from './rules/no-date.ts';
import noDisable from './rules/no-disable.ts';
import noDynamicErrorMessage from './rules/no-dynamic-error-message.ts';
import noRawHttp from './rules/no-raw-http.ts';
import noRawSql from './rules/no-raw-sql.ts';
import noSystemClock from './rules/no-system-clock.ts';

const plugin = {
  meta: { name: '@tactus/eslint-plugin' },
  rules: {
    'no-date': noDate,
    'no-disable': noDisable,
    'no-dynamic-error-message': noDynamicErrorMessage,
    'no-raw-http': noRawHttp,
    'no-raw-sql': noRawSql,
    'no-system-clock': noSystemClock,
  },
};

// typescript-eslint's rule types don't line up with ESLint's; they are the same at runtime.
export default plugin as unknown as ESLint.Plugin;
