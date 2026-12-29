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
  '/api/v1/auth/email-code': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Request an email sign-in code */
    post: operations['requestEmailCode'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/auth/email-code/verify': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Exchange an email code for a session */
    post: operations['verifyEmailCode'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/session': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Get the current session */
    get: operations['getSession'];
    put?: never;
    post?: never;
    /** End the current session */
    delete: operations['signOut'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/me/orgs': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List the organizations the signed-in person can access */
    get: operations['listMyOrgs'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/me': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Get my membership and organization-wide capabilities */
    get: operations['getMyOrgMembership'];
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
    SessionInfo: {
      person: {
        /** Format: uuid */
        id: string;
        /** Format: email */
        email: string;
        displayName: string;
        locale: string | null;
        timeZone: string | null;
      };
      session: {
        /** Format: uuid */
        id: string;
        /** Format: date-time */
        expiresAt: string;
      };
    };
    OrgSummary: {
      /** Format: uuid */
      id: string;
      slug: string;
      name: string;
      /** @enum {string} */
      status: 'evaluation' | 'live';
      locale: string;
      timeZone: string;
    };
    OrgMembership: {
      org: components['schemas']['OrgSummary'];
      /** Format: uuid */
      orgPersonId: string;
      displayName: string;
      capabilities: components['schemas']['Capability'][];
    };
    /** @enum {string} */
    Capability:
      | 'people:read'
      | 'people:write'
      | 'people:read_sensitive'
      | 'schedule:read'
      | 'schedule:write'
      | 'schedule:read_sensitive'
      | 'attendance:read'
      | 'attendance:write'
      | 'attendance:read_sensitive'
      | 'rosters:read'
      | 'rosters:write'
      | 'rosters:read_sensitive'
      | 'auditions:read'
      | 'auditions:write'
      | 'auditions:read_sensitive'
      | 'music:read'
      | 'music:write'
      | 'music:read_sensitive'
      | 'mail:read'
      | 'mail:write'
      | 'mail:read_sensitive'
      | 'comms:read'
      | 'comms:write'
      | 'comms:read_sensitive'
      | 'production_ops:read'
      | 'production_ops:write'
      | 'production_ops:read_sensitive'
      | 'admin:read'
      | 'admin:write'
      | 'admin:read_sensitive';
  };
  responses: never;
  parameters: {
    /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
    TactusAsOf: string;
  };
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
  requestEmailCode: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          email: string;
        };
      };
    };
    responses: {
      /** @description The request was accepted. */
      202: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      /** @description Too many requests */
      429: {
        headers: {
          /** @description Seconds to wait before retrying. */
          'Retry-After': number;
          /** @description The affected policy and hourly quota. */
          'RateLimit-Policy': string;
          /** @description Available requests and window in seconds. */
          RateLimit: string;
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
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
  verifyEmailCode: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          email: string;
          code: string;
        };
      };
    };
    responses: {
      /** @description The signed-in person and session. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SessionInfo'];
        };
      };
      /** @description Too many requests */
      429: {
        headers: {
          /** @description Seconds to wait before retrying. */
          'Retry-After': number;
          /** @description The affected policy and hourly quota. */
          'RateLimit-Policy': string;
          /** @description Available requests and window in seconds. */
          RateLimit: string;
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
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
  getSession: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The signed-in person and session. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SessionInfo'];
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
  signOut: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The session cookie was cleared. */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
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
  listMyOrgs: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Accessible organizations sorted by name. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['OrgSummary'][];
          };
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
  getMyOrgMembership: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Membership in this organization. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['OrgMembership'];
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
