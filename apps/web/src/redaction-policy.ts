import { redactionPolicy } from '@tactus/observability/sentry-scrub';
import sensitiveKeys from './generated/sensitive-keys.json' with { type: 'json' };

export const browserRedactionPolicy = redactionPolicy(sensitiveKeys);
