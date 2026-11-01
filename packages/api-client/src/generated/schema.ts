// Generated from apps/api by `pnpm --filter @tactus/api generate:openapi`. Do not edit.

export interface paths {
  '/api/v1/health': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Check that the API is up
     * @description Liveness only: it never touches the database and reports no version or dependency details.
     */
    get: operations['getHealth'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
}
export type webhooks = Record<string, never>;
export interface components {
  schemas: {
    Problem: {
      /** @description https://jointactus.com/problems/<slug>. Clients localize from this. */
      type: string;
      /** @description Fixed English text for the type. */
      title: string;
      status: number;
      /** @description English. Never echoes input values. */
      detail?: string;
      /** @description urn:uuid:<request ID>, as in X-Request-Id. */
      instance: string;
      /** @description Only on validation-failed. */
      errors?: {
        /** @description RFC 6901 JSON Pointer under a location root: /body, /query, /path, or /headers. */
        pointer: string;
        /** @description The Zod issue code, e.g. invalid_type. */
        code: string;
        /** @description English, for debugging only. Never echoes input values. */
        message: string;
      }[];
      /** @description Only on command-rejected: a stable snake_case domain code, such as conflict. Clients localize from it. */
      code?: string;
      /** @description Only on command-rejected, and optional: directory data about the refusal, such as IDs. */
      details?: {
        [key: string]: unknown;
      };
    };
    Health: {
      /** @enum {string} */
      status: 'ok';
    };
  };
  responses: never;
  parameters: never;
  requestBodies: never;
  headers: never;
  pathItems: never;
}
export type $defs = Record<string, never>;
export interface operations {
  getHealth: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The API is up. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Health'];
        };
      };
      /** @description Client error */
      '4XX': {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description Server error */
      '5XX': {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
}
