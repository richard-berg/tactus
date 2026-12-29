import { z } from '@hono/zod-openapi';
import type { Context } from 'hono';
import type { core, ZodError } from 'zod';
import type { AppEnv } from './context.ts';

/**
 * The single source of each problem type's slug, status, and title (RFC 9457). Titles are fixed
 * English. Clients localize from `type` and `errors[].code`, never from `title` or `detail` (ADR-032).
 */
export const problemTypes = {
  unauthenticated: { status: 401, title: 'Unauthenticated' },
  'passkey-failed': { status: 400, title: 'Passkey sign-in failed' },
  'invalid-code': { status: 400, title: 'Invalid code' },
  'malformed-request': { status: 400, title: 'Malformed request' },
  'cross-site-request': { status: 403, title: 'Cross-site request rejected' },
  forbidden: { status: 403, title: 'Forbidden' },
  'not-found': { status: 404, title: 'Not found' },
  'payload-too-large': { status: 413, title: 'Payload too large' },
  'unsupported-media-type': { status: 415, title: 'Unsupported media type' },
  'rate-limited': { status: 429, title: 'Too many requests' },
  'validation-failed': { status: 422, title: 'Validation failed' },
  /** A domain rule refused a command. 409 by default; a rule may choose 422. Carries `code`. */
  'command-rejected': { status: 409, title: 'Command rejected' },
  /** A write was attempted while viewing the org as of a past instant (ADR-024, invariant 16). */
  'time-travel-read-only': {
    status: 409,
    title: 'Read-only while time travelling',
  },
  'internal-error': { status: 500, title: 'Internal error' },
} as const satisfies Record<string, { status: number; title: string }>;

export type ProblemSlug = keyof typeof problemTypes;

export const PROBLEM_TYPE_BASE = 'https://jointactus.com/problems/';
export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

export function problemTypeUri(slug: ProblemSlug): string {
  return `${PROBLEM_TYPE_BASE}${slug}`;
}

export const ValidationErrorSchema = z.object({
  pointer: z.string().openapi({
    description:
      'RFC 6901 JSON Pointer under a location root: /body, /query, /path, or /headers.',
  }),
  code: z
    .string()
    .openapi({ description: 'The Zod issue code, e.g. invalid_type.' }),
  message: z.string().openapi({
    description: 'English, for debugging only. Never echoes input values.',
  }),
});

export const ProblemSchema = z
  .object({
    type: z.string().openapi({
      description: `${PROBLEM_TYPE_BASE}<slug>. Clients localize from this.`,
    }),
    title: z
      .string()
      .openapi({ description: 'Fixed English text for the type.' }),
    status: z.number().int(),
    detail: z
      .string()
      .optional()
      .openapi({ description: 'English. Never echoes input values.' }),
    instance: z
      .string()
      .openapi({ description: 'urn:uuid:<request ID>, as in X-Request-Id.' }),
    errors: z
      .array(ValidationErrorSchema)
      .optional()
      .openapi({ description: 'Only on validation-failed.' }),
    code: z.string().optional().openapi({
      description:
        'Only on command-rejected: a stable snake_case domain code, such as conflict. Clients localize from it.',
    }),
    details: z.record(z.string(), z.unknown()).optional().openapi({
      description:
        'Only on command-rejected, and optional: directory data about the refusal, such as IDs.',
    }),
  })
  .openapi('Problem');

export type Problem = z.infer<typeof ProblemSchema>;
export type ValidationError = z.infer<typeof ValidationErrorSchema>;

const problemContent = {
  [PROBLEM_CONTENT_TYPE]: { schema: ProblemSchema },
} as const;

/** Spread into every route's `responses`, so each operation documents its problem responses. */
export const problemResponses = {
  '4XX': { description: 'Client error', content: problemContent },
  '5XX': { description: 'Server error', content: problemContent },
} as const;

/** Writes a problem response for the current request. */
export function problem(
  c: Context<AppEnv>,
  slug: ProblemSlug,
  extra: {
    detail?: string;
    errors?: ValidationError[];
    /** command-rejected only: 409 (the default) or 422. */
    status?: 409 | 422;
    code?: string;
    details?: Readonly<Record<string, unknown>>;
  } = {},
) {
  const { title } = problemTypes[slug];
  const status = extra.status ?? problemTypes[slug].status;
  const body: Problem = {
    type: problemTypeUri(slug),
    title,
    status,
    ...(extra.detail === undefined ? {} : { detail: extra.detail }),
    instance: `urn:uuid:${c.var.ctx.requestId}`,
    ...(extra.errors === undefined ? {} : { errors: extra.errors }),
    ...(extra.code === undefined ? {} : { code: extra.code }),
    ...(extra.details === undefined ? {} : { details: { ...extra.details } }),
  };
  return c.json(body, status, {
    'Content-Type': PROBLEM_CONTENT_TYPE,
  });
}

/** Where each validator target lives in a pointer. */
const LOCATIONS: Record<string, string> = {
  json: 'body',
  form: 'body',
  query: 'query',
  param: 'path',
  header: 'headers',
  cookie: 'cookies',
};

/** RFC 6901: `~` becomes `~0` and `/` becomes `~1`. */
export function escapePointerToken(token: string): string {
  return token.replaceAll('~', '~0').replaceAll('/', '~1');
}

export function toValidationErrors(
  target: string,
  error: ZodError,
): ValidationError[] {
  const root = `/${LOCATIONS[target] ?? target}`;
  return error.issues.map((issue) => ({
    pointer: pointerFor(root, issue.path),
    code: issue.code,
    message: issueMessage(issue),
  }));
}

/** For errors that kept only the issue code, such as a command's `CommandInputError`. */
const CODE_MESSAGES: Readonly<Record<string, string>> = {
  invalid_type: 'Invalid type',
  too_small: 'Too small',
  too_big: 'Too big',
  invalid_format: 'Invalid format',
  not_multiple_of: 'Not an allowed multiple',
  unrecognized_keys: 'Unrecognized key',
  invalid_union: 'Matches none of the allowed shapes',
  invalid_key: 'Invalid key',
  invalid_element: 'Invalid element',
};

export function issueCodeMessage(code: string): string {
  return CODE_MESSAGES[code] ?? 'Invalid value';
}

/** A pointer under `root` (such as `/body`) for an issue path. */
export function pointerFor(root: string, path: readonly PropertyKey[]): string {
  return (
    root + path.map((key) => `/${escapePointerToken(String(key))}`).join('')
  );
}

/**
 * Built only from the schema's side of the issue, never from Zod's message, which can quote the
 * input (an unrecognized key, a custom refinement's text).
 */
function issueMessage(issue: core.$ZodIssue): string {
  switch (issue.code) {
    case 'invalid_type':
      return `Expected ${issue.expected}`;
    case 'too_small':
      return `Must be ${issue.inclusive === false ? 'more than' : 'at least'} ${String(issue.minimum)}${unit(issue.origin)}`;
    case 'too_big':
      return `Must be ${issue.inclusive === false ? 'less than' : 'at most'} ${String(issue.maximum)}${unit(issue.origin)}`;
    case 'invalid_format':
      if (issue.format === 'email')
        return 'Enter a valid email address using ASCII characters only. Internationalized email addresses are not supported.';
      return `Invalid ${issue.format}`;
    case 'not_multiple_of':
      return `Must be a multiple of ${String(issue.divisor)}`;
    case 'unrecognized_keys':
      return 'Unrecognized key';
    case 'invalid_union':
      return 'Matches none of the allowed shapes';
    case 'invalid_key':
      return 'Invalid key';
    case 'invalid_element':
      return 'Invalid element';
    case 'invalid_value':
    case 'custom':
      return 'Invalid value';
  }
}

function unit(origin: string): string {
  switch (origin) {
    case 'string':
      return ' characters';
    case 'array':
    case 'set':
      return ' items';
    case 'file':
      return ' bytes';
    default:
      return '';
  }
}
