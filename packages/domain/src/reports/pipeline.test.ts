import { expect, test } from 'vitest';
import { parseAudienceExpression } from '../audience/index.ts';
import { PIPELINE_PRESETS } from './pipeline.ts';

test.each(PIPELINE_PRESETS)(
  'pipeline preset $key is a valid saved expression',
  ({ expression }) => {
    expect(parseAudienceExpression(expression).ok).toBe(true);
  },
);
