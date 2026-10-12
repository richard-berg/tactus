import { expect, test } from 'vitest';
import * as domain from './index.js';

test('module loads', () => {
  expect(domain).toBeDefined();
});
