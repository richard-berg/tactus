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
  '/api/v1/orgs/{orgId}/people': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List people with current section assignments */
    get: operations['listPeople'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/people/{orgPersonId}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Get a person, section history, groups and positions */
    get: operations['getPerson'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/mail-allowlist': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List addresses allowed to receive evaluation mail */
    get: operations['listMailAllowlist'];
    put?: never;
    /** Allow an address to receive evaluation mail */
    post: operations['addMailAllowlistEntry'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/mail-allowlist/{mailAllowlistEntryId}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    /** Remove an address from the evaluation mail allowlist */
    delete: operations['removeMailAllowlistEntry'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/captured-mail': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List captured messages, newest first */
    get: operations['listCapturedMail'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/captured-mail/{capturedMailId}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read a captured message */
    get: operations['getCapturedMail'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/imports/profile': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read the import profile */
    get: operations['getImportProfile'];
    /** Create or update the import profile */
    put: operations['putImportProfile'];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/imports/connectors': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List connectors and their org flags */
    get: operations['listImportConnectors'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/imports/sources': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List configured sources and connection status */
    get: operations['listImportSources'];
    put?: never;
    /** Configure an import source */
    post: operations['createImportSource'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/imports/sources/{sourceId}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    /** Remove a source and destroy its credentials */
    delete: operations['deleteImportSource'];
    options?: never;
    head?: never;
    /** Edit a source label or configuration */
    patch: operations['updateImportSource'];
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/imports/sources/{sourceId}/credentials': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    /** Replace write-only credentials and queue a connection check */
    put: operations['putImportSourceCredentials'];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/imports/sources/{sourceId}/check': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Queue a connection check */
    post: operations['checkImportSource'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/imports/runs': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List import runs, newest first */
    get: operations['listImportRuns'];
    put?: never;
    /** Start an evaluation import */
    post: operations['startImportRun'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/imports/runs/{runId}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read progress and counts for one import run */
    get: operations['getImportRun'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/imports/runs/{runId}/review-items': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Page through review proposals in import order */
    get: operations['listImportReviewItems'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/imports/runs/{runId}/decisions': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Record a batch of review answers and repeat mapping */
    post: operations['recordImportDecisions'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/imports/runs/{runId}/decisions/reset': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Remove saved answers and repeat mapping */
    post: operations['resetImportDecisions'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/imports/runs/{runId}/commit': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Commit a reviewed import */
    post: operations['commitImportRun'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/imports/runs/{runId}/cancel': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Cancel an active import before it starts committing */
    post: operations['cancelImportRun'];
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
    ImportDecisionValue:
      | components['schemas']['ImportDecisionValue.identity.email_match']
      | components['schemas']['ImportDecisionValue.identity.shared_email']
      | components['schemas']['ImportDecisionValue.identity.link']
      | components['schemas']['ImportDecisionValue.identity.partition']
      | components['schemas']['ImportDecisionValue.identity.unmatched'];
    'ImportDecisionValue.identity.email_match': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'identity.email_match';
      /** @enum {string} */
      value: 'same' | 'different';
    };
    'ImportDecisionValue.identity.shared_email': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'identity.shared_email';
      /** @enum {string} */
      value: 'same' | 'different';
    };
    'ImportDecisionValue.identity.link': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'identity.link';
      /** @enum {string} */
      value: 'same' | 'different';
    };
    'ImportDecisionValue.identity.partition': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'identity.partition';
      value: {
        /** Format: uuid */
        sourceId: string;
        type: string;
        id: string;
      }[][];
    };
    'ImportDecisionValue.identity.unmatched': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'identity.unmatched';
      /** @enum {string} */
      value: 'create' | 'skip';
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
    PeoplePage: {
      items: components['schemas']['PersonListItem'][];
      nextCursor: string | null;
      /** Format: date-time */
      asOf: string;
      /** @description First page only. Each section in ensemble and sibling order, with the IDs of itself and its descendants. */
      sectionOptions?: components['schemas']['SectionOption'][];
    };
    PersonListItem: {
      /** Format: uuid */
      id: string;
      givenName: string;
      familyName: string | null;
      preferredName: string | null;
      displayName: string;
      pronouns: string | null;
      linked: boolean;
      sections: components['schemas']['SectionRef'][];
    };
    SectionRef: {
      /** Format: uuid */
      ensembleId: string;
      /** Format: uuid */
      sectionId: string;
      name: string;
      abbreviation: string | null;
      color: string | null;
      /** Format: uuid */
      parentSectionId: string | null;
    };
    SectionOption: components['schemas']['SectionRef'] & {
      matchingSectionIds: string[];
    };
    PersonDetail: {
      /** Format: uuid */
      id: string;
      givenName: string;
      familyName: string | null;
      preferredName: string | null;
      displayName: string;
      pronouns: string | null;
      linked: boolean;
      sections: components['schemas']['SectionRef'][];
      /** Format: date-time */
      asOf: string;
      bio: string | null;
      personal: {
        email: string | null;
        phone: string | null;
        address: {
          lines: string[];
          locality?: string;
          region?: string;
          postalCode?: string;
          country: string;
        } | null;
        /** Format: date */
        birthday: string | null;
      } | null;
      sectionHistory: {
        section: components['schemas']['SectionRef'];
        /** Format: date-time */
        from: string;
        /** Format: date-time */
        to: string | null;
      }[];
      groups: {
        /** Format: uuid */
        id: string;
        name: string;
        /** Format: date-time */
        from: string;
        /** Format: date-time */
        to: string | null;
      }[];
      positions: {
        /** Format: uuid */
        id: string;
        name: string;
        /** Format: date-time */
        from: string;
        /** Format: date-time */
        to: string | null;
      }[];
    };
    MailAllowlistEntry: {
      /** Format: uuid */
      id: string;
      /** Format: email */
      address: string;
      note: string | null;
      /** Format: date-time */
      createdAt: string;
    };
    CapturedMailSummary: {
      /** Format: uuid */
      id: string;
      /** @enum {string} */
      origin: 'report' | 'reminder' | 'list' | 'notification';
      /** Format: uuid */
      originId: string | null;
      /** @enum {string} */
      reason: 'not_allowlisted' | 'replay';
      /** Format: date-time */
      asOf: string | null;
      /** Format: date-time */
      capturedAt: string;
      subject: string;
      recipientCount: number;
    };
    CapturedMail: {
      /** Format: uuid */
      id: string;
      /** @enum {string} */
      origin: 'report' | 'reminder' | 'list' | 'notification';
      /** Format: uuid */
      originId: string | null;
      /** @enum {string} */
      reason: 'not_allowlisted' | 'replay';
      /** Format: date-time */
      asOf: string | null;
      /** Format: date-time */
      capturedAt: string;
      subject: string;
      /** Format: uuid */
      orgId: string;
      intendedRecipients: string[];
      fromHeader: string;
      replyTo: string[];
      textBody: string;
      htmlBody: string | null;
      headers: {
        [key: string]: string;
      };
      idempotencyKey: string | null;
    };
    ImportProfile: {
      /** @enum {string} */
      preset: 'generic' | 'cantori';
      /** Format: uuid */
      id: string;
    };
    ImportSource:
      | components['schemas']['ImportSource.choirgenius']
      | components['schemas']['ImportSource.monday'];
    'ImportSource.choirgenius': {
      /** Format: uuid */
      id: string;
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      connector: 'choirgenius';
      label: string;
      config: {
        baseUrl: string;
        /** Format: date */
        historyFrom: string;
      };
      hasCredentials: boolean;
      /** @enum {string} */
      connectionStatus:
        'untested' | 'ok' | 'auth_failed' | 'unreachable' | 'error';
      /** Format: date-time */
      connectionCheckedAt: string | null;
      /** Format: date-time */
      lastFetchedAt: string | null;
      connectorEnabled: boolean;
    };
    'ImportSource.monday': {
      /** Format: uuid */
      id: string;
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      connector: 'monday';
      label: string;
      config: {
        workspaceId: string;
        /** @default ^Roster (\d{4})-(\d{2})$ */
        rosterBoardPattern: string;
        /** @default ^Auditions$ */
        auditionsBoardPattern: string;
        /** @default {} */
        columns: {
          email?: string;
          voicePart?: string;
          chorusEmails?: string;
          socialEmails?: string;
          sectionLeader?: string;
          sectionCoordinator?: string;
          bio?: string;
          website?: string;
          heardAbout?: string;
          inquiryDate?: string;
          auditionDate?: string;
          result?: string;
          notes?: string;
        };
      };
      hasCredentials: boolean;
      /** @enum {string} */
      connectionStatus:
        'untested' | 'ok' | 'auth_failed' | 'unreachable' | 'error';
      /** Format: date-time */
      connectionCheckedAt: string | null;
      /** Format: date-time */
      lastFetchedAt: string | null;
      connectorEnabled: boolean;
    };
    'CreateImportSource.choirgenius': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      connector: 'choirgenius';
      label: string;
      config: {
        baseUrl: string;
        /** Format: date */
        historyFrom: string;
      };
    };
    'CreateImportSource.monday': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      connector: 'monday';
      label: string;
      config: {
        workspaceId: string;
        /** @default ^Roster (\d{4})-(\d{2})$ */
        rosterBoardPattern?: string;
        /** @default ^Auditions$ */
        auditionsBoardPattern?: string;
        /** @default {} */
        columns?: {
          email?: string;
          voicePart?: string;
          chorusEmails?: string;
          socialEmails?: string;
          sectionLeader?: string;
          sectionCoordinator?: string;
          bio?: string;
          website?: string;
          heardAbout?: string;
          inquiryDate?: string;
          auditionDate?: string;
          result?: string;
          notes?: string;
        };
      };
    };
    ImportRunSummary: {
      /** Format: uuid */
      id: string;
      /** @enum {string} */
      status:
        | 'queued'
        | 'fetching'
        | 'mapping'
        | 'awaiting_review'
        | 'committing'
        | 'committed'
        | 'failed'
        | 'cancelled';
      /** @enum {string} */
      mode: 'initial' | 'replay';
      autoCommit: boolean;
      /** Format: date-time */
      startedAt: string;
      /** Format: date-time */
      finishedAt: string | null;
      /** @enum {string|null} */
      errorCode:
        | 'auth_failed'
        | 'unreachable'
        | 'blocked_address'
        | 'rate_limited'
        | 'timeout'
        | 'too_large'
        | 'unexpected_response'
        | 'credentials_missing'
        | 'connector_disabled'
        | 'cancelled'
        | 'commit_conflict'
        | 'internal'
        | null;
    };
    ImportRun: {
      /** Format: uuid */
      id: string;
      /** @enum {string} */
      status:
        | 'queued'
        | 'fetching'
        | 'mapping'
        | 'awaiting_review'
        | 'committing'
        | 'committed'
        | 'failed'
        | 'cancelled';
      /** @enum {string} */
      mode: 'initial' | 'replay';
      autoCommit: boolean;
      /** Format: date-time */
      startedAt: string;
      /** Format: date-time */
      finishedAt: string | null;
      /** @enum {string|null} */
      errorCode:
        | 'auth_failed'
        | 'unreachable'
        | 'blocked_address'
        | 'rate_limited'
        | 'timeout'
        | 'too_large'
        | 'unexpected_response'
        | 'credentials_missing'
        | 'connector_disabled'
        | 'cancelled'
        | 'commit_conflict'
        | 'internal'
        | null;
      progress: {
        /** @enum {string} */
        phase:
          | 'queued'
          | 'fetching'
          | 'mapping'
          | 'awaiting_review'
          | 'committing'
          | 'committed'
          | 'failed'
          | 'cancelled';
        /** Format: uuid */
        sourceId?: string;
        done: number;
        total?: number;
      };
      counts: {
        entities: {
          [key: string]: {
            created: number;
            updated: number;
            unchanged: number;
          };
        };
        reviews: {
          [key: string]: {
            pending: number;
            decided: number;
            defaulted: number;
          };
        };
      };
    };
    ReviewItem: {
      /** Format: uuid */
      id: string;
      /** @enum {string} */
      kind:
        | 'identity.email_match'
        | 'identity.shared_email'
        | 'identity.link'
        | 'identity.partition'
        | 'identity.unmatched';
      blocking: boolean;
      /** @enum {string} */
      status: 'pending' | 'decided' | 'defaulted';
      proposal: components['schemas']['ImportReviewProposal'];
      defaultValue: components['schemas']['ImportDecisionValue'];
      decidedValue?: components['schemas']['ImportDecisionValue'];
      changedSinceDecision: boolean;
    };
    ImportReviewProposal:
      | components['schemas']['ImportReviewProposal.identity.email_match']
      | components['schemas']['ImportReviewProposal.identity.shared_email']
      | components['schemas']['ImportReviewProposal.identity.link']
      | components['schemas']['ImportReviewProposal.identity.partition']
      | components['schemas']['ImportReviewProposal.identity.unmatched'];
    'ImportReviewProposal.identity.email_match': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'identity.email_match';
      value: {
        left: {
          displayName: string;
          emails: string[];
          context: string;
        };
        right: {
          displayName: string;
          emails: string[];
          context: string;
        };
      };
    };
    'ImportReviewProposal.identity.shared_email': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'identity.shared_email';
      value: {
        left: {
          displayName: string;
          emails: string[];
          context: string;
        };
        right: {
          displayName: string;
          emails: string[];
          context: string;
        };
      };
    };
    'ImportReviewProposal.identity.link': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'identity.link';
      value: {
        left: {
          displayName: string;
          emails: string[];
          context: string;
        };
        right: {
          displayName: string;
          emails: string[];
          context: string;
        };
        /** @enum {string} */
        reason:
          'name' | 'partial_name' | 'name_email_mismatch' | 'existing_entities';
      };
    };
    'ImportReviewProposal.identity.partition': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'identity.partition';
      value: {
        members: {
          displayName: string;
          emails: string[];
          context: string;
        }[];
      };
    };
    'ImportReviewProposal.identity.unmatched': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'identity.unmatched';
      value: {
        displayName: string;
        emails: string[];
        context: string;
      };
    };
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
  listPeople: {
    parameters: {
      query?: {
        /** @description Opaque cursor from the previous page. */
        cursor?: string;
        limit?: number;
      };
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
      /** @description Directory in ID order. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['PeoplePage'];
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
  getPerson: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        orgPersonId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Profile with contact information for admins only. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['PersonDetail'];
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
  listMailAllowlist: {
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
      /** @description Allowed addresses. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['MailAllowlistEntry'][];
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
  addMailAllowlistEntry: {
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
    requestBody: {
      content: {
        'application/json': {
          /** Format: email */
          address: string;
          note?: string;
        };
      };
    };
    responses: {
      /** @description Address already listed. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['MailAllowlistEntry'];
        };
      };
      /** @description Address added. */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['MailAllowlistEntry'];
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
  removeMailAllowlistEntry: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        mailAllowlistEntryId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Address removed. */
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
  listCapturedMail: {
    parameters: {
      query?: {
        cursor?: string;
        limit?: number;
        origin?: 'report' | 'reminder' | 'list' | 'notification';
        originId?: string;
        reason?: 'not_allowlisted' | 'replay';
      };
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
      /** @description Captured messages, including replay output. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['CapturedMailSummary'][];
            /** Format: uuid */
            nextCursor: string | null;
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
  getCapturedMail: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        capturedMailId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Captured message. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CapturedMail'];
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
  getImportProfile: {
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
      /** @description Import profile. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ImportProfile'];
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
  putImportProfile: {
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
    requestBody: {
      content: {
        'application/json': {
          /** @enum {string} */
          preset: 'generic' | 'cantori';
        };
      };
    };
    responses: {
      /** @description Saved profile. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ImportProfile'];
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
  listImportConnectors: {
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
      /** @description Import connectors. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: {
              /** @enum {string} */
              connector: 'choirgenius' | 'monday';
              enabled: boolean;
            }[];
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
  listImportSources: {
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
      /** @description Sources without credentials or references. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['ImportSource'][];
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
  createImportSource: {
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
    requestBody: {
      content: {
        'application/json':
          | components['schemas']['CreateImportSource.choirgenius']
          | components['schemas']['CreateImportSource.monday'];
      };
    };
    responses: {
      /** @description Created source. */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ImportSource'];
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
  deleteImportSource: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        sourceId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Source removed. */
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
  updateImportSource: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        sourceId: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          label?: string;
          config?:
            | {
                baseUrl: string;
                /** Format: date */
                historyFrom: string;
              }
            | {
                workspaceId: string;
                /** @default ^Roster (\d{4})-(\d{2})$ */
                rosterBoardPattern?: string;
                /** @default ^Auditions$ */
                auditionsBoardPattern?: string;
                /** @default {} */
                columns?: {
                  email?: string;
                  voicePart?: string;
                  chorusEmails?: string;
                  socialEmails?: string;
                  sectionLeader?: string;
                  sectionCoordinator?: string;
                  bio?: string;
                  website?: string;
                  heardAbout?: string;
                  inquiryDate?: string;
                  auditionDate?: string;
                  result?: string;
                  notes?: string;
                };
              };
        };
      };
    };
    responses: {
      /** @description Updated source. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ImportSource'];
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
  putImportSourceCredentials: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        sourceId: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json':
          | {
              /** Format: password */
              username: string;
              /** Format: password */
              password: string;
            }
          | {
              /** Format: password */
              token: string;
            };
      };
    };
    responses: {
      /** @description Credentials replaced. */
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
  checkImportSource: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        sourceId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Accepted. */
      202: {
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
  listImportRuns: {
    parameters: {
      query?: {
        cursor?: string;
        limit?: number;
      };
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
      /** @description Run history. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['ImportRunSummary'][];
            /** Format: uuid */
            nextCursor: string | null;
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
  startImportRun: {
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
    requestBody: {
      content: {
        'application/json': {
          /** @enum {string} */
          mode: 'initial' | 'replay';
          autoCommit: boolean;
        };
      };
    };
    responses: {
      /** @description Created run. */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ImportRun'];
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
  getImportRun: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        runId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Poll every two seconds during an active run. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ImportRun'];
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
  listImportReviewItems: {
    parameters: {
      query?: {
        cursor?: string;
        limit?: number;
        kind?:
          | 'identity.email_match'
          | 'identity.shared_email'
          | 'identity.link'
          | 'identity.partition'
          | 'identity.unmatched';
        status?: 'pending' | 'decided' | 'defaulted';
      };
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        runId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Proposals and matching saved answers. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['ReviewItem'][];
            /** Format: uuid */
            nextCursor: string | null;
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
  recordImportDecisions: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        runId: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          decisions: {
            /** Format: uuid */
            reviewItemId: string;
            value: components['schemas']['ImportDecisionValue'];
          }[];
        };
      };
    };
    responses: {
      /** @description Accepted. */
      202: {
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
  resetImportDecisions: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        runId: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          reviewItemIds: string[];
        };
      };
    };
    responses: {
      /** @description Accepted. */
      202: {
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
  commitImportRun: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        runId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Accepted. */
      202: {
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
  cancelImportRun: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        runId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Accepted. */
      202: {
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
}
