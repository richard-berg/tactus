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
  '/api/v1/passkeys/registration-options': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Prepare a discoverable passkey for the current person */
    post: operations['startPasskeyRegistration'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/passkeys': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List the current person’s passkeys */
    get: operations['listPasskeys'];
    put?: never;
    /** Verify and save a new passkey */
    post: operations['finishPasskeyRegistration'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/passkeys/{passkeyId}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    /** Remove a passkey from the current account */
    delete: operations['deletePasskey'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/auth/passkey/options': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Prepare a passkey sign-in without an email address */
    post: operations['startPasskeySignIn'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/auth/passkey/verify': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Exchange a passkey assertion for a session */
    post: operations['finishPasskeySignIn'];
    delete?: never;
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
  '/api/v1/orgs/{orgId}/seasons': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List seasons with inclusive local dates */
    get: operations['listSeasons'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/productions': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List productions, optionally filtered by season */
    get: operations['listProductions'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/productions/{productionId}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Show a production and its events */
    get: operations['getProduction'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/events': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List events overlapping [from, to) within a window of at most 400 days */
    get: operations['listEvents'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/events/{eventId}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Show an event with its production and last schedule change */
    get: operations['getEvent'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/productions/{productionId}/roster': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List active roster entries and event overrides by effective section */
    get: operations['getProductionRoster'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/productions/{productionId}/attendance': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Show attendance and RSVPs by person and event */
    get: operations['getProductionAttendance'];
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
  '/api/v1/orgs/{orgId}/report-schedules': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List report schedules */
    get: operations['listReportSchedules'];
    put?: never;
    /** Schedule a report */
    post: operations['createReportSchedule'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/report-schedules/{scheduleId}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read a report schedule */
    get: operations['getReportSchedule'];
    /** Replace a report schedule */
    put: operations['updateReportSchedule'];
    post?: never;
    /** Delete a report schedule and its runs */
    delete: operations['deleteReportSchedule'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/report-kinds': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List registered reports and parameter schemas */
    get: operations['listReportKinds'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/report-schedules/{scheduleId}/runs': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List runs, newest occurrence first */
    get: operations['listReportRuns'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/replays': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Replay one scheduled run into the captured outbox
     * @description Uses the current definition, including inactive targets. The body instant overrides cadence and offset. Relative reminders require a matching subject. Rejected under Tactus-As-Of.
     */
    post: operations['replayScheduledRun'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/reports/pre-rehearsal': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read expected attendance by section for a selected or upcoming event */
    get: operations['getPreRehearsalDashboard'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/reports/attendance-events': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List counted events readable by the attendance team */
    get: operations['listAttendanceReportEvents'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/ensembles': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List ensembles for policy configuration */
    get: operations['listAttendancePolicyEnsembles'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/ensembles/{ensembleId}/attendance-policy': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read the attendance ladder for an ensemble */
    get: operations['getAttendancePolicy'];
    /** Create or replace an ensemble’s attendance ladder */
    put: operations['putAttendancePolicy'];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/events/{eventId}/attendance-policy/condition-preview': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Compare a single rule with an effective attendance step without saving */
    post: operations['previewAttendanceCondition'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/events/{eventId}/attendance-policy/threshold-preview': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Compare thresholds in the current attendance scope without saving */
    post: operations['previewAttendanceThresholds'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/events/{eventId}/attendance-policy/version-preview': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Compare an event’s effective ladder with a recorded version without saving */
    post: operations['previewAttendancePolicyVersion'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/ensembles/{ensembleId}/attendance-policy/versions': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List attendance policy versions recorded by the browsing instant */
    get: operations['listAttendancePolicyVersions'];
    put?: never;
    /** Save an attendance policy with optional scheduling and production adoption */
    post: operations['configureAttendancePolicyVersion'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/reports/pipeline': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read the next-production pipeline */
    get: operations['getPipelineView'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/reports/pipeline/presets': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Append missing pipeline presets */
    post: operations['installPipelinePresets'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/reports/pipeline/sections': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    /** Replace the ordered pipeline sections */
    put: operations['setPipelineSections'];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/reports/rehearsal-debrief': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read attendance and policy guidance for a selected or recently ended event */
    get: operations['getRehearsalDebrief'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/reminder-rules/presets': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Install a reminder preset as an editable rule and template */
    post: operations['installReminderPreset'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/reminder-rules': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List reminder rules */
    get: operations['listReminderRules'];
    put?: never;
    /** Create a reminder rule */
    post: operations['createReminderRule'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/reminder-rules/{ruleId}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read a reminder rule */
    get: operations['getReminderRule'];
    /** Replace a reminder rule */
    put: operations['updateReminderRule'];
    post?: never;
    /** Delete a reminder rule and its runs */
    delete: operations['deleteReminderRule'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/reminder-rules/{ruleId}/runs': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List runs, newest occurrence first */
    get: operations['listReminderRuns'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/message-templates': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List up to 500 message templates by name */
    get: operations['listMessageTemplates'];
    put?: never;
    /** Create a message template */
    post: operations['createMessageTemplate'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/message-templates/{templateId}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read a message template */
    get: operations['getMessageTemplate'];
    /** Replace a template name and content, keeping its kind */
    put: operations['updateMessageTemplate'];
    post?: never;
    /** Delete a message template */
    delete: operations['deleteMessageTemplate'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/message-template-catalogs': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List merge field catalogs by kind and field path */
    get: operations['listMergeFieldCatalogs'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/message-templates/preview': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Preview a saved template or draft for one member */
    post: operations['previewMessageTemplate'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/api/v1/orgs/{orgId}/message-templates/test-send': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Send a test copy to the signed-in author only */
    post: operations['testSendMessageTemplate'];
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
  '/api/v1/orgs/{orgId}/imports/runs/{runId}/review-clusters': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Page through available identity clusters for this import */
    get: operations['listImportReviewClusters'];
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
    TemplateIssue: {
      /** @enum {string} */
      part: 'subject' | 'body';
      /** @enum {string} */
      code:
        | 'syntax'
        | 'unknown_field'
        | 'dynamic_access'
        | 'forbidden_tag'
        | 'unknown_filter'
        | 'too_large'
        | 'catalog_version';
      line: number;
      column: number;
      path?: string;
    };
    ImportDecisionValue:
      | components['schemas']['ImportDecisionValue.identity.email_match']
      | components['schemas']['ImportDecisionValue.identity.shared_email']
      | components['schemas']['ImportDecisionValue.identity.link']
      | components['schemas']['ImportDecisionValue.identity.partition']
      | components['schemas']['ImportDecisionValue.identity.unmatched']
      | components['schemas']['ImportDecisionValue.structure.season_start']
      | components['schemas']['ImportDecisionValue.structure.season']
      | components['schemas']['ImportDecisionValue.structure.ensemble']
      | components['schemas']['ImportDecisionValue.structure.voice_part']
      | components['schemas']['ImportDecisionValue.structure.section_disagreement']
      | components['schemas']['ImportDecisionValue.taxonomy.cg_label']
      | components['schemas']['ImportDecisionValue.taxonomy.cg_subgroup']
      | components['schemas']['ImportDecisionValue.taxonomy.monday_flag']
      | components['schemas']['ImportDecisionValue.schedule.event_type']
      | components['schemas']['ImportDecisionValue.schedule.production']
      | components['schemas']['ImportDecisionValue.schedule.weight_rules']
      | components['schemas']['ImportDecisionValue.auditions.result_label']
      | components['schemas']['ImportDecisionValue.auditions.group_season']
      | components['schemas']['ImportDecisionValue.auditions.custom_fields']
      | components['schemas']['ImportDecisionValue.rosters.status_label']
      | components['schemas']['ImportDecisionValue.rosters.partial_override']
      | components['schemas']['ImportDecisionValue.attendance.unresolved_row']
      | components['schemas']['ImportDecisionValue.rsvp.values']
      | components['schemas']['ImportDecisionValue.attendance.values'];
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
      value:
        | ('create' | 'skip')
        | {
            clusterKey: {
              /** Format: uuid */
              sourceId: string;
              type: string;
              id: string;
            };
            clusterRevision: string;
            /** @enum {string} */
            action: 'link';
          };
    };
    'ImportDecisionValue.structure.season_start': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'structure.season_start';
      value: {
        monthDay: string;
      };
    };
    'ImportDecisionValue.structure.season': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'structure.season';
      value: {
        name: string;
        /** Format: date */
        startsOn: string;
        /** Format: date */
        endsOn: string;
      };
    };
    'ImportDecisionValue.structure.ensemble': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'structure.ensemble';
      value: {
        name: string;
      };
    };
    'ImportDecisionValue.structure.voice_part': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'structure.voice_part';
      value:
        | {
            /** @enum {string} */
            action: 'section';
            parent?: string;
            name: string;
            abbreviation: string;
            color: string;
          }
        | {
            /** @enum {string} */
            action: 'none';
          };
    };
    'ImportDecisionValue.structure.section_disagreement': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'structure.section_disagreement';
      /** @enum {string} */
      value: 'monday' | 'choirgenius';
    };
    'ImportDecisionValue.taxonomy.cg_label': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'taxonomy.cg_label';
      value:
        | {
            /** @enum {string} */
            action: 'group';
            name: string;
          }
        | {
            /** @enum {string} */
            action: 'drop';
          };
    };
    'ImportDecisionValue.taxonomy.cg_subgroup': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'taxonomy.cg_subgroup';
      value:
        | {
            /** @enum {string} */
            action: 'group';
            name: string;
          }
        | {
            /** @enum {string} */
            action: 'drop';
          };
    };
    'ImportDecisionValue.taxonomy.monday_flag': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'taxonomy.monday_flag';
      value:
        | {
            /** @enum {string} */
            action: 'group';
            name: string;
          }
        | {
            /** @enum {string} */
            action: 'position';
            name: string;
          }
        | {
            /** @enum {string} */
            action: 'drop';
          };
    };
    'ImportDecisionValue.schedule.event_type': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'schedule.event_type';
      value: {
        name: string;
        color: string;
        tracksAttendance: boolean;
        defaultWeight: string | number;
        /** @enum {string} */
        productionRole: 'performance' | 'rehearsal' | 'standalone';
      };
    };
    'ImportDecisionValue.schedule.production': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'schedule.production';
      value: {
        name: string;
        /** @enum {string} */
        kind: 'cycle' | 'one_off';
        include: boolean;
      };
    };
    'ImportDecisionValue.schedule.weight_rules': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'schedule.weight_rules';
      value: {
        rules: {
          titleContains: string;
          weight: number;
        }[];
      };
    };
    'ImportDecisionValue.auditions.result_label': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'auditions.result_label';
      value: {
        name: string;
        /** @enum {string} */
        category:
          | 'inquiry'
          | 'scheduled'
          | 'auditioned'
          | 'accepted'
          | 'waitlisted'
          | 'declined'
          | 'withdrawn';
      };
    };
    'ImportDecisionValue.auditions.group_season': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'auditions.group_season';
      value:
        | {
            seasonName: string;
          }
        | {
            /** @enum {string} */
            action: 'skip';
          };
    };
    'ImportDecisionValue.auditions.custom_fields': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'auditions.custom_fields';
      value: {
        website:
          | {
              /** @enum {string} */
              action: 'field';
              label: string;
            }
          | {
              /** @enum {string} */
              action: 'drop';
            };
        heard_about:
          | {
              /** @enum {string} */
              action: 'field';
              label: string;
            }
          | {
              /** @enum {string} */
              action: 'drop';
            };
      };
    };
    'ImportDecisionValue.rosters.status_label': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'rosters.status_label';
      value:
        | {
            name: string;
            color: string;
            /** @enum {string} */
            category: 'candidate' | 'on_roster' | 'off_roster';
            /** @enum {string} */
            action: 'state';
          }
        | {
            /** @enum {string} */
            action: 'none';
          };
    };
    'ImportDecisionValue.rosters.partial_override': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'rosters.partial_override';
      value: {
        enabled: boolean;
        label: string;
      };
    };
    'ImportDecisionValue.attendance.unresolved_row': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'attendance.unresolved_row';
      value:
        | {
            /** @enum {string} */
            action: 'drop';
          }
        | {
            /** @enum {string} */
            action: 'assign';
            clusterKey: {
              /** Format: uuid */
              sourceId: string;
              type: string;
              id: string;
            };
          };
    };
    'ImportDecisionValue.rsvp.values': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'rsvp.values';
      value: {
        /** @enum {string} */
        0: 'yes' | 'no' | 'maybe' | 'partial' | 'virtual';
        /** @enum {string} */
        1: 'yes' | 'no' | 'maybe' | 'partial' | 'virtual';
        /** @enum {string} */
        0.5: 'yes' | 'no' | 'maybe' | 'partial' | 'virtual';
        /** @enum {string} */
        v: 'yes' | 'no' | 'maybe' | 'partial' | 'virtual';
      };
    };
    'ImportDecisionValue.attendance.values': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'attendance.values';
      value: {
        defs: {
          name: string;
          color: string;
          sortOrder?: number;
          /** @enum {string} */
          category: 'present' | 'partial' | 'absent' | 'excused';
          credit: string | number | null;
          flagInDebrief?: boolean;
        }[];
        map: {
          0: string;
          1: string;
          0.5: {
            normal: string;
            weighted: string;
          };
        };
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
    PasskeyCreationOptions: {
      rp: {
        id: string;
        /** @enum {string} */
        name: 'Tactus';
      };
      user: {
        id: string;
        name: string;
        displayName: string;
      };
      challenge: string;
      pubKeyCredParams: {
        /** @enum {string} */
        type: 'public-key';
        alg: number;
      }[];
      timeout: number;
      excludeCredentials: {
        /** @enum {string} */
        type: 'public-key';
        id: string;
        transports?: (
          'ble' | 'cable' | 'hybrid' | 'internal' | 'nfc' | 'smart-card' | 'usb'
        )[];
      }[];
      authenticatorSelection: {
        /** @enum {string} */
        residentKey: 'required';
        /** @enum {boolean} */
        requireResidentKey: true;
        /** @enum {string} */
        userVerification: 'preferred';
      };
      /** @enum {string} */
      attestation: 'none';
    };
    PasskeySummary: {
      /** Format: uuid */
      id: string;
      name: string | null;
      /** Format: date-time */
      createdAt: string;
      deviceType: string;
      backedUp: boolean;
    };
    PasskeyRequestOptions: {
      challenge: string;
      rpId: string;
      timeout: number;
      /** @enum {string} */
      userVerification: 'preferred';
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
      productionAttendance?: boolean;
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
      /** @description Active production entries. Empty without rosters:read. */
      productions: {
        /** Format: uuid */
        productionId: string;
        name: string;
        /** Format: uuid */
        stateDefId: string | null;
        /** @enum {string|null} */
        category: 'candidate' | 'on_roster' | 'off_roster' | null;
      }[];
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
    SeasonsPage: {
      items: components['schemas']['Season'][];
      nextCursor: string | null;
      /** Format: date-time */
      asOf: string;
    };
    Season: {
      /** Format: uuid */
      id: string;
      name: string;
      /** Format: date */
      startsOn: string;
      /** Format: date */
      endsOn: string;
    };
    ProductionsPage: {
      items: components['schemas']['ProductionSummary'][];
      nextCursor: string | null;
      /** Format: date-time */
      asOf: string;
    };
    ProductionSummary: {
      /** Format: uuid */
      id: string;
      name: string;
      /** @enum {string} */
      state: 'proposed' | 'polling' | 'confirmed' | 'completed' | 'cancelled';
      /** Format: uuid */
      seasonId: string;
      /** Format: uuid */
      ensembleId: string;
      span: {
        /** Format: date-time */
        from: string;
        /** Format: date-time */
        to: string;
      } | null;
      /** Format: date-time */
      anchorAt: string | null;
      eventCount: number;
    };
    ProductionDetail: {
      /** Format: uuid */
      id: string;
      name: string;
      /** @enum {string} */
      state: 'proposed' | 'polling' | 'confirmed' | 'completed' | 'cancelled';
      /** Format: uuid */
      seasonId: string;
      /** Format: uuid */
      ensembleId: string;
      span: {
        /** Format: date-time */
        from: string;
        /** Format: date-time */
        to: string;
      } | null;
      /** Format: date-time */
      anchorAt: string | null;
      eventCount: number;
      canReadRoster: boolean;
      canReadAttendance: boolean;
      /** Format: date-time */
      asOf: string;
      events: components['schemas']['EventSummary'][];
    };
    EventSummary: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      productionId: string | null;
      title: string;
      eventType: {
        /** Format: uuid */
        id: string;
        name: string;
        color: string;
        tracksAttendance: boolean;
      };
      /** @enum {string} */
      status: 'scheduled' | 'tentative' | 'cancelled';
      /** Format: date-time */
      startsAt: string;
      /** Format: date-time */
      endsAt: string;
      timeZone: string;
      allDay: boolean;
      /** Format: date */
      startDate: string | null;
      /** Format: date */
      endDate: string | null;
      /** Format: date-time */
      callAt: string | null;
      location: string | null;
      public: boolean;
      weight: string;
    };
    EventsPage: {
      items: components['schemas']['EventSummary'][];
      nextCursor: string | null;
      /** Format: date-time */
      asOf: string;
    };
    EventDetail: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      productionId: string | null;
      title: string;
      eventType: {
        /** Format: uuid */
        id: string;
        name: string;
        color: string;
        tracksAttendance: boolean;
      };
      /** @enum {string} */
      status: 'scheduled' | 'tentative' | 'cancelled';
      /** Format: date-time */
      startsAt: string;
      /** Format: date-time */
      endsAt: string;
      timeZone: string;
      allDay: boolean;
      /** Format: date */
      startDate: string | null;
      /** Format: date */
      endDate: string | null;
      /** Format: date-time */
      callAt: string | null;
      location: string | null;
      public: boolean;
      weight: string;
      /** Format: date-time */
      asOf: string;
      production: {
        /** Format: uuid */
        id: string;
        name: string;
      } | null;
      /** Format: date-time */
      scheduleChangedAt: string | null;
    };
    RosterView: {
      /** Format: date-time */
      asOf: string;
      sections: {
        /** Format: uuid */
        id: string;
        name: string;
        abbreviation: string | null;
        color: string | null;
        /** Format: uuid */
        parentSectionId: string | null;
        order: number;
      }[];
      stateDefs: {
        /** Format: uuid */
        id: string;
        name: string;
        color: string;
        order: number;
        /** @enum {string} */
        category: 'candidate' | 'on_roster' | 'off_roster';
      }[];
      entries: {
        /** Format: uuid */
        orgPersonId: string;
        displayName: string;
        givenName: string;
        familyName: string | null;
        /** Format: uuid */
        sectionId: string | null;
        /** @enum {string|null} */
        sectionSource: 'override' | 'anchor' | 'span' | null;
        /** Format: uuid */
        stateDefId: string | null;
        eventOverrides: {
          /** Format: uuid */
          eventId: string;
          /** @enum {string} */
          category: 'on_roster' | 'off_roster';
        }[];
      }[];
    };
    AttendanceGrid: {
      /** Format: date-time */
      asOf: string;
      events: components['schemas']['EventSummary'][];
      valueDefs: {
        /** Format: uuid */
        id: string;
        name: string;
        color: string;
        order: number;
        /** @enum {string} */
        category: 'present' | 'partial' | 'absent' | 'excused';
        credit: string | null;
        flagInDebrief: boolean;
      }[];
      rows: {
        /** Format: uuid */
        orgPersonId: string;
        displayName: string;
        givenName: string;
        familyName: string | null;
        /** Format: uuid */
        sectionId: string | null;
        cells: {
          /** Format: uuid */
          eventId: string;
          /** @enum {string|null} */
          rosterCategory: 'candidate' | 'on_roster' | 'off_roster' | null;
          /** @enum {string|null} */
          rsvp: 'yes' | 'no' | 'maybe' | 'partial' | 'virtual' | null;
          /** Format: uuid */
          attendanceValueId: string | null;
          /** @enum {string|null} */
          attendanceSource:
            'admin' | 'kiosk' | 'qr' | 'leave' | 'import' | null;
          unmarked: boolean;
        }[];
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
    ReportSchedule: {
      name: string;
      kind: string;
      cadence: {
        weekdays: number[];
        time: string;
      };
      recipients: (
        | {
            /** @enum {string} */
            kind: 'position';
            /** Format: uuid */
            positionId: string;
          }
        | {
            /** @enum {string} */
            kind: 'audience';
            expression: {
              [key: string]: unknown;
            };
          }
      )[];
      /** Format: uuid */
      replyToPositionId: string | null;
      parameters: {
        [key: string]: unknown;
      };
      active: boolean;
      /** Format: uuid */
      id: string;
    };
    ReportScheduleInput: {
      name: string;
      kind: string;
      cadence: {
        weekdays: number[];
        time: string;
      };
      recipients: (
        | {
            /** @enum {string} */
            kind: 'position';
            /** Format: uuid */
            positionId: string;
          }
        | {
            /** @enum {string} */
            kind: 'audience';
            expression: {
              [key: string]: unknown;
            };
          }
      )[];
      /** Format: uuid */
      replyToPositionId?: string | null;
      parameters?: {
        [key: string]: unknown;
      };
      active?: boolean;
    };
    ReportRun: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      scheduleId: string;
      /** Format: date-time */
      firesAt: string;
      /** Format: date-time */
      committedAt: string;
      /** @enum {string} */
      outcome: 'sent' | 'nothing_to_send' | 'failed';
      recipientCount: number;
      /** @enum {string|null} */
      errorKind: 'plan_error' | 'invalid_parameters' | 'unknown_kind' | null;
      /** @description Warning when positive. Recipients excluded at planning or delivery because access could not be verified. */
      excludedCount: number;
    };
    ReplayResult: {
      target: components['schemas']['ReplayTarget'];
      asOf: string;
      /** @enum {string} */
      outcome: 'captured' | 'nothing_to_send';
      capturedMailIds: string[];
      recipientCount: number;
      noAddress: number;
      suppressed: {
        leave: number;
        cap: number;
      };
    };
    ReplayTarget:
      | {
          /** @enum {string} */
          kind: 'report_schedule';
          /** Format: uuid */
          id: string;
        }
      | {
          /** @enum {string} */
          kind: 'reminder_rule';
          /** Format: uuid */
          id: string;
          subject?: {
            /** @enum {string} */
            type: 'event' | 'production';
            /** Format: uuid */
            id: string;
          };
        };
    ReplayRequest: {
      target: components['schemas']['ReplayTarget'];
      /** @description RFC 3339 with offset, from 1970 through now. */
      asOf: string;
    };
    PreRehearsalDashboard: {
      /** Format: date-time */
      asOf: string;
      event: {
        /** Format: uuid */
        id: string;
        title: string;
        /** Format: date-time */
        startsAt: string;
        /** Format: date-time */
        endsAt: string;
        timeZone: string;
        /** Format: uuid */
        productionId: string;
        productionName: string;
      };
      sections: {
        /** Format: uuid */
        sectionId: string | null;
        name: string;
        abbreviation: string | null;
        color: string | null;
      }[];
      rows: {
        /** Format: uuid */
        sectionId: string | null;
        counts: {
          confirmed: number;
          maybe: number;
          absent: number;
          excused: number;
          not_marked: number;
        };
      }[];
      totals: {
        confirmed: number;
        maybe: number;
        absent: number;
        excused: number;
        not_marked: number;
      };
      lists: {
        absent: {
          /** Format: uuid */
          orgPersonId: string;
          displayName: string;
          /** Format: uuid */
          sectionId: string | null;
        }[];
        partial: {
          /** Format: uuid */
          orgPersonId: string;
          displayName: string;
          /** Format: uuid */
          sectionId: string | null;
        }[];
        virtual: {
          /** Format: uuid */
          orgPersonId: string;
          displayName: string;
          /** Format: uuid */
          sectionId: string | null;
        }[];
        maybe: {
          /** Format: uuid */
          orgPersonId: string;
          displayName: string;
          /** Format: uuid */
          sectionId: string | null;
        }[];
        excused: {
          /** Format: uuid */
          orgPersonId: string;
          displayName: string;
          /** Format: uuid */
          sectionId: string | null;
        }[];
        notMarked: {
          /** Format: uuid */
          orgPersonId: string;
          displayName: string;
          /** Format: uuid */
          sectionId: string | null;
        }[];
      };
    };
    AttendanceReportEventsPage: {
      items: components['schemas']['AttendanceReportEvent'][];
      nextCursor: string | null;
      /** Format: date-time */
      asOf: string;
    };
    AttendanceReportEvent: {
      /** Format: uuid */
      id: string;
      title: string;
      /** Format: date-time */
      startsAt: string;
      /** Format: date-time */
      endsAt: string;
      timeZone: string;
      productionName: string;
      /** Format: uuid */
      ensembleId: string;
    };
    AttendancePolicyEnsemblesPage: {
      items: components['schemas']['AttendancePolicyEnsemble'][];
      nextCursor: string | null;
      /** Format: date-time */
      asOf: string;
    };
    AttendancePolicyEnsemble: {
      /** Format: uuid */
      id: string;
      name: string;
      isDefault: boolean;
    };
    AttendancePolicy: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      ensembleId: string;
      name: string;
      /** @enum {string} */
      scope: 'production' | 'season' | 'rolling_window';
      windowDays: number | null;
      atRiskThreshold: string | null;
      atRiskCountsProjected: boolean;
      steps: {
        threshold: string;
        name: string;
        guidance: string;
      }[];
    };
    AttendanceConditionPreview: {
      /** Format: date-time */
      asOf: string;
      entered: number;
      exited: number;
      matched: number;
      people: {
        /** Format: uuid */
        id: string;
        displayName: string;
        reached: boolean;
        matched: boolean;
        facts: {
          matched: boolean;
          numerator: string;
          denominator: string;
        }[];
      }[];
    };
    AttendanceCondition:
      | {
          /** @enum {string} */
          kind: 'absencePoints';
          /** @enum {string} */
          op: 'lt' | 'lte' | 'eq' | 'gte' | 'gt';
          n: string;
        }
      | {
          /** @enum {string} */
          kind: 'rate';
          weighted?: boolean;
          /** @enum {string} */
          op: 'lt' | 'lte' | 'eq' | 'gte' | 'gt';
          n: string;
        }
      | {
          /** @enum {string} */
          kind: 'consecutiveAbsences';
          /** @enum {string} */
          run: 'current' | 'longest';
          /** @enum {string} */
          op: 'lt' | 'lte' | 'eq' | 'gte' | 'gt';
          n: number;
        }
      | {
          /** @enum {string} */
          kind: 'absences';
          /** @enum {string} */
          category: 'any' | 'unmarked' | 'marked' | 'awol';
          mandatoryOnly?: boolean;
          /** @enum {string} */
          op: 'lt' | 'lte' | 'eq' | 'gte' | 'gt';
          n: number;
        }
      | {
          /** @enum {string} */
          kind: 'and' | 'or';
          of: components['schemas']['AttendanceCondition'][];
        }
      | {
          /** @enum {string} */
          kind: 'not';
          of: components['schemas']['AttendanceCondition'];
        };
    AttendanceThresholdPreview: {
      /** Format: date-time */
      asOf: string;
      people: {
        /** Format: uuid */
        id: string;
        displayName: string;
      }[];
      steps: {
        position: number;
        current: string | null;
        proposed: string | null;
        entered: string[];
        exited: string[];
      }[];
    };
    AttendanceVersionPreview: components['schemas']['AttendanceThresholdPreview'] & {
      currentScope: {
        /** @enum {string} */
        scope: 'production' | 'season' | 'rolling_window';
        windowDays: number | null;
      };
      proposedScope: {
        /** @enum {string} */
        scope: 'production' | 'season' | 'rolling_window';
        windowDays: number | null;
      };
    };
    AttendancePolicyInput: {
      name: string;
      /** @enum {string} */
      scope: 'production' | 'season' | 'rolling_window';
      windowDays: number | null;
      atRiskThreshold: string | null;
      atRiskCountsProjected: boolean;
      steps: {
        threshold: string;
        name: string;
        guidance: string;
      }[];
    };
    AttendancePolicyVersionsPage: {
      items: components['schemas']['AttendancePolicyVersion'][];
      nextCursor: string | null;
      /** Format: date-time */
      asOf: string;
    };
    AttendancePolicyVersion: {
      /** Format: uuid */
      id: string;
      revision: number;
      /** Format: date-time */
      recordedAt: string;
      /** Format: date-time */
      effectiveAt: string;
      baseline: boolean;
      policy: components['schemas']['AttendancePolicy'];
    };
    AttendancePolicyVersionInput: {
      name: string;
      /** @enum {string} */
      scope: 'production' | 'season' | 'rolling_window';
      windowDays: number | null;
      atRiskThreshold: string | null;
      atRiskCountsProjected: boolean;
      steps: {
        threshold: string;
        name: string;
        guidance: string;
      }[];
      /** Format: date-time */
      effectiveAt?: string;
      adoptProductionIds?: string[];
    };
    PipelineView: {
      /** Format: date-time */
      asOf: string;
      current: {
        /** Format: uuid */
        id: string;
        name: string;
        /** Format: date-time */
        firstEventStartsAt: string | null;
        /** Format: date-time */
        performanceStartsAt: string | null;
        /** Format: uuid */
        seasonId: string;
      } | null;
      next: {
        /** Format: uuid */
        id: string;
        name: string;
        /** Format: date-time */
        firstEventStartsAt: string | null;
        /** Format: date-time */
        performanceStartsAt: string | null;
        /** Format: uuid */
        seasonId: string;
      } | null;
      sections: {
        /** Format: uuid */
        groupId: string;
        name: string;
        /** @enum {string} */
        emphasis: 'action' | 'info';
        /** @enum {string|null} */
        presetKey:
          | 'next_undecided'
          | 'returners'
          | 'joining_auditionees'
          | 'uncommitted_auditionees'
          | 'departures'
          | null;
        members: {
          /** Format: uuid */
          orgPersonId: string;
          displayName: string;
          /** Format: uuid */
          sectionId: string | null;
        }[];
      }[];
    };
    RehearsalDebrief: {
      /** Format: date-time */
      asOf: string;
      event: {
        /** Format: uuid */
        id: string;
        title: string;
        /** Format: date-time */
        startsAt: string;
        /** Format: date-time */
        endsAt: string;
        timeZone: string;
        /** Format: uuid */
        productionId: string;
        productionName: string;
        weight: string;
      };
      scope: {
        /** @enum {string} */
        kind: 'production' | 'season' | 'rolling_window';
        /** Format: uuid */
        productionId: string | null;
        /** Format: uuid */
        seasonId: string | null;
        windowDays: number | null;
      };
      sections: {
        /** Format: uuid */
        sectionId: string | null;
        name: string;
        abbreviation: string | null;
        color: string | null;
      }[];
      tonight: {
        columns: {
          key: string;
          /** @enum {string} */
          kind: 'attended' | 'absent' | 'excused' | 'flagged';
          /** Format: uuid */
          attendanceValueDefId: string | null;
          label: string;
        }[];
        rows: {
          /** Format: uuid */
          sectionId: string | null;
          counts: {
            [key: string]: number;
          };
        }[];
        totals: {
          [key: string]: number;
        };
      };
      absenceNotice: string | null;
      absences: {
        /** Format: uuid */
        orgPersonId: string;
        displayName: string;
        /** Format: uuid */
        sectionId: string | null;
        /** @enum {string} */
        kind: 'marked' | 'awol';
        unmarked: boolean;
        points: string;
        pointsAfter: string;
        step: {
          position: number;
          name: string;
          isHighest?: boolean;
        } | null;
      }[];
      guidance: {
        position: number;
        name: string;
        isHighest?: boolean;
        guidance: string;
      }[];
      hasUnmarked: boolean;
      flagged: {
        /** Format: uuid */
        attendanceValueDefId: string;
        name: string;
        people: {
          /** Format: uuid */
          orgPersonId: string;
          displayName: string;
          /** Format: uuid */
          sectionId: string | null;
        }[];
      }[];
      unexpectedMarks: {
        /** Format: uuid */
        orgPersonId: string;
        displayName: string;
        /** Format: uuid */
        sectionId: string | null;
        valueName: string;
      }[];
      production: {
        /** Format: date-time */
        spanStart: string;
        /** Format: date-time */
        spanEnd: string;
        rows: {
          /** Format: uuid */
          sectionId: string | null;
          onRoster: number;
          atRisk: number;
        }[];
        onRosterTotal: number;
        candidates: {
          /** Format: uuid */
          orgPersonId: string;
          displayName: string;
          /** Format: uuid */
          sectionId: string | null;
        }[];
        atRisk: {
          /** Format: uuid */
          orgPersonId: string;
          displayName: string;
          /** Format: uuid */
          sectionId: string | null;
          pointsTotal: string;
          pointsSoFar: string;
          flaggedCount: number;
          step: {
            position: number;
            name: string;
            isHighest?: boolean;
          } | null;
        }[];
        atRiskThreshold: string | null;
        atRiskCountsProjected: boolean;
      };
    };
    ReminderRule: {
      name: string;
      trigger:
        | {
            /** @enum {string} */
            kind: 'event_relative';
            offsetMinutes: number;
            eventTypeIds: string[] | null;
          }
        | {
            /** @enum {string} */
            kind: 'production_start_relative';
            offsetMinutes: number;
            /** Format: uuid */
            ensembleId: string | null;
          }
        | {
            /** @enum {string} */
            kind: 'recurring';
            cadence: {
              weekdays: number[];
              time: string;
            };
            /** @default null */
            contextEventTypeIds: string[] | null;
            contextProduction:
              | {
                  /** @enum {string} */
                  kind: 'id';
                  id: string;
                }
              | {
                  /** @enum {string} */
                  kind: 'current' | 'next';
                  ensemble?: string;
                }
              | {
                  /** @enum {string} */
                  kind: 'previous';
                  n: number;
                  ensemble?: string;
                }
              | null;
          };
      audience: {
        [key: string]: unknown;
      };
      /** Format: uuid */
      templateId: string;
      /**
       * @default reminders
       * @enum {string}
       */
      category:
        | 'schedule_changes'
        | 'reminders'
        | 'mentions_comments'
        | 'bulletins'
        | 'tasks'
        | 'admin_reports';
      /**
       * @default normal
       * @enum {string}
       */
      urgency: 'normal' | 'low';
      /**
       * Format: uuid
       * @default null
       */
      replyToPositionId: string | null;
      /** @default 1 */
      capCount: number;
      /** @default 1 */
      capDays: number;
      /** @default true */
      active: boolean;
      /** Format: uuid */
      id: string;
    };
    MessageTemplate: {
      name: string;
      /** @enum {string} */
      kind: 'event_relative' | 'production_start_relative' | 'recurring';
      subject: string;
      body: string;
      /** Format: uuid */
      id: string;
      catalogVersion: number;
      /** Format: date-time */
      updatedAt: string;
    };
    ReminderRuleInput: {
      name: string;
      trigger:
        | {
            /** @enum {string} */
            kind: 'event_relative';
            offsetMinutes: number;
            eventTypeIds: string[] | null;
          }
        | {
            /** @enum {string} */
            kind: 'production_start_relative';
            offsetMinutes: number;
            /** Format: uuid */
            ensembleId: string | null;
          }
        | {
            /** @enum {string} */
            kind: 'recurring';
            cadence: {
              weekdays: number[];
              time: string;
            };
            /** @default null */
            contextEventTypeIds?: string[] | null;
            contextProduction:
              | {
                  /** @enum {string} */
                  kind: 'id';
                  id: string;
                }
              | {
                  /** @enum {string} */
                  kind: 'current' | 'next';
                  ensemble?: string;
                }
              | {
                  /** @enum {string} */
                  kind: 'previous';
                  n: number;
                  ensemble?: string;
                }
              | null;
          };
      audience: {
        [key: string]: unknown;
      };
      /** Format: uuid */
      templateId: string;
      /**
       * @default reminders
       * @enum {string}
       */
      category?:
        | 'schedule_changes'
        | 'reminders'
        | 'mentions_comments'
        | 'bulletins'
        | 'tasks'
        | 'admin_reports';
      /**
       * @default normal
       * @enum {string}
       */
      urgency?: 'normal' | 'low';
      /**
       * Format: uuid
       * @default null
       */
      replyToPositionId?: string | null;
      /** @default 1 */
      capCount?: number;
      /** @default 1 */
      capDays?: number;
      /** @default true */
      active?: boolean;
    };
    ReminderRun: {
      occurrenceKey: string;
      /** Format: date-time */
      firesAt: string;
      subject: {
        /** @enum {string} */
        type: 'event' | 'production';
        /** Format: uuid */
        id: string;
      } | null;
      /** @enum {string} */
      outcome: 'sent' | 'nothing_to_send' | 'failed';
      recipientCount: number;
      suppressedLeave: number;
      suppressedCap: number;
      suppressedEmpty: number;
      noAddress: number;
    };
    MessageTemplateInput: {
      name: string;
      /** @enum {string} */
      kind: 'event_relative' | 'production_start_relative' | 'recurring';
      subject: string;
      body: string;
    };
    MergeFieldCatalog: {
      /** @enum {string} */
      kind: 'event_relative' | 'production_start_relative' | 'recurring';
      version: number;
      fields: {
        path: string;
        /** @enum {string} */
        type: 'string' | 'instant' | 'number' | 'boolean' | 'list';
        description: string;
        item?: {
          path: string;
          /** @enum {string} */
          type: 'string' | 'instant' | 'number' | 'boolean' | 'list';
          description: string;
        }[];
        skipRecipientIfEmpty?: boolean;
      }[];
    };
    RenderedPreview: {
      subject: string;
      text: string;
      html: string;
    };
    PreviewMessageTemplateInput: {
      template:
        | {
            /** @enum {string} */
            kind: 'event_relative' | 'production_start_relative' | 'recurring';
            subject: string;
            body: string;
          }
        | {
            /** Format: uuid */
            id: string;
          };
      /** Format: uuid */
      orgPersonId: string;
      subject?: {
        /** @enum {string} */
        type: 'event' | 'production';
        /** Format: uuid */
        id: string;
      };
      /** Format: uuid */
      contextProductionId?: string;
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
      wipe: boolean;
      /** Format: date-time */
      wipedAt: string | null;
      requiresWipe?: boolean;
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
      wipe: boolean;
      /** Format: date-time */
      wipedAt: string | null;
      requiresWipe?: boolean;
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
        /** Format: uuid */
        mappingId?: string;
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
        planned?: {
          [key: string]: number;
        };
        reviews: {
          [key: string]: {
            pending: number;
            decided: number;
            defaulted: number;
          };
        };
        dropped?: {
          [key: string]: number;
        };
      };
    };
    ImportReviewCluster: {
      displayName: string;
      emails: string[];
      context: string;
      clusterKey: {
        /** Format: uuid */
        sourceId: string;
        type: string;
        id: string;
      };
      clusterRevision: string;
      /** Format: uuid */
      id: string;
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
        | 'identity.unmatched'
        | 'structure.season_start'
        | 'structure.season'
        | 'people.emails'
        | 'structure.ensemble'
        | 'structure.voice_part'
        | 'structure.section_disagreement'
        | 'taxonomy.cg_label'
        | 'taxonomy.cg_subgroup'
        | 'taxonomy.monday_flag'
        | 'schedule.event_type'
        | 'schedule.production'
        | 'schedule.weight_rules'
        | 'schedule.unplaced_events'
        | 'auditions.result_label'
        | 'auditions.group_season'
        | 'auditions.custom_fields'
        | 'rosters.status_label'
        | 'rosters.partial_override'
        | 'attendance.unresolved_row'
        | 'rsvp.values'
        | 'attendance.values'
        | 'attendance.skipped';
      blocking: boolean;
      /** @enum {string} */
      status: 'pending' | 'decided' | 'defaulted';
      proposal: components['schemas']['ImportReviewProposal'];
      defaultValue:
        | components['schemas']['ImportDecisionValue.identity.email_match']
        | components['schemas']['ImportDecisionValue.identity.shared_email']
        | components['schemas']['ImportDecisionValue.identity.link']
        | components['schemas']['ImportDecisionValue.identity.partition']
        | components['schemas']['ImportDecisionValue.identity.unmatched']
        | components['schemas']['ImportDecisionValue.structure.season_start']
        | components['schemas']['ImportDecisionValue.structure.season']
        | components['schemas']['ImportDecisionValue.structure.ensemble']
        | components['schemas']['ImportDecisionValue.structure.voice_part']
        | components['schemas']['ImportDecisionValue.structure.section_disagreement']
        | components['schemas']['ImportDecisionValue.taxonomy.cg_label']
        | components['schemas']['ImportDecisionValue.taxonomy.cg_subgroup']
        | components['schemas']['ImportDecisionValue.taxonomy.monday_flag']
        | components['schemas']['ImportDecisionValue.schedule.event_type']
        | components['schemas']['ImportDecisionValue.schedule.production']
        | components['schemas']['ImportDecisionValue.schedule.weight_rules']
        | components['schemas']['ImportDecisionValue.auditions.result_label']
        | components['schemas']['ImportDecisionValue.auditions.group_season']
        | components['schemas']['ImportDecisionValue.auditions.custom_fields']
        | components['schemas']['ImportDecisionValue.rosters.status_label']
        | components['schemas']['ImportDecisionValue.rosters.partial_override']
        | components['schemas']['ImportDecisionValue.attendance.unresolved_row']
        | components['schemas']['ImportDecisionValue.rsvp.values']
        | components['schemas']['ImportDecisionValue.attendance.values']
        | components['schemas']['ImportReviewDefault.people.emails']
        | components['schemas']['ImportReviewDefault.schedule.unplaced_events']
        | components['schemas']['ImportReviewDefault.attendance.skipped'];
      decidedValue?: components['schemas']['ImportDecisionValue'];
      changedSinceDecision: boolean;
    };
    ImportReviewProposal:
      | components['schemas']['ImportReviewProposal.identity.email_match']
      | components['schemas']['ImportReviewProposal.identity.shared_email']
      | components['schemas']['ImportReviewProposal.identity.link']
      | components['schemas']['ImportReviewProposal.identity.partition']
      | components['schemas']['ImportReviewProposal.identity.unmatched']
      | components['schemas']['ImportReviewProposal.structure.season_start']
      | components['schemas']['ImportReviewProposal.structure.season']
      | components['schemas']['ImportReviewProposal.people.emails']
      | components['schemas']['ImportReviewProposal.structure.ensemble']
      | components['schemas']['ImportReviewProposal.structure.voice_part']
      | components['schemas']['ImportReviewProposal.structure.section_disagreement']
      | components['schemas']['ImportReviewProposal.taxonomy.cg_label']
      | components['schemas']['ImportReviewProposal.taxonomy.cg_subgroup']
      | components['schemas']['ImportReviewProposal.taxonomy.monday_flag']
      | components['schemas']['ImportReviewProposal.schedule.event_type']
      | components['schemas']['ImportReviewProposal.schedule.production']
      | components['schemas']['ImportReviewProposal.schedule.weight_rules']
      | components['schemas']['ImportReviewProposal.schedule.unplaced_events']
      | components['schemas']['ImportReviewProposal.auditions.result_label']
      | components['schemas']['ImportReviewProposal.auditions.group_season']
      | components['schemas']['ImportReviewProposal.auditions.custom_fields']
      | components['schemas']['ImportReviewProposal.rosters.status_label']
      | components['schemas']['ImportReviewProposal.rosters.partial_override']
      | components['schemas']['ImportReviewProposal.attendance.unresolved_row']
      | components['schemas']['ImportReviewProposal.rsvp.values']
      | components['schemas']['ImportReviewProposal.attendance.values']
      | components['schemas']['ImportReviewProposal.attendance.skipped'];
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
        memberKeys?: {
          /** Format: uuid */
          sourceId: string;
          type: string;
          id: string;
        }[];
        linked?: number[][];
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
        clusterKey?: {
          /** Format: uuid */
          sourceId: string;
          type: string;
          id: string;
        };
        conflict?: boolean;
      };
    };
    'ImportReviewProposal.structure.season_start': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'structure.season_start';
      value: {
        monthDay: string;
      };
    };
    'ImportReviewProposal.structure.season': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'structure.season';
      value: {
        name: string;
        /** Format: date */
        startsOn: string;
        /** Format: date */
        endsOn: string;
      };
    };
    'ImportReviewProposal.people.emails': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'people.emails';
      value: {
        displayName: string;
        emails: string[];
      };
    };
    'ImportReviewProposal.structure.ensemble': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'structure.ensemble';
      value: {
        name: string;
      };
    };
    'ImportReviewProposal.structure.voice_part': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'structure.voice_part';
      value: {
        label: string;
        color: string | null;
        conflictingEdit?: {
          /** @enum {string} */
          action: 'section';
          parent?: string;
          name: string;
          abbreviation: string;
          color: string;
        };
        conflictingParent?: string;
        conflictingParts?: string[];
      };
    };
    'ImportReviewProposal.structure.section_disagreement': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'structure.section_disagreement';
      value: {
        displayName: string;
        monday: string;
        choirgenius: string;
        season: string;
      };
    };
    'ImportReviewProposal.taxonomy.cg_label': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'taxonomy.cg_label';
      value: {
        name: string;
        /** @enum {boolean} */
        invalidName?: true;
        conflictingTarget?:
          | {
              /** @enum {string} */
              action: 'group';
              name: string;
            }
          | {
              /** @enum {string} */
              action: 'position';
              name: string;
            };
      };
    };
    'ImportReviewProposal.taxonomy.cg_subgroup': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'taxonomy.cg_subgroup';
      value: {
        name: string;
        /** @enum {boolean} */
        invalidName?: true;
        conflictingTarget?:
          | {
              /** @enum {string} */
              action: 'group';
              name: string;
            }
          | {
              /** @enum {string} */
              action: 'position';
              name: string;
            };
      };
    };
    'ImportReviewProposal.taxonomy.monday_flag': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'taxonomy.monday_flag';
      value: {
        /** @enum {string} */
        flag:
          | 'chorusEmails'
          | 'socialEmails'
          | 'sectionLeader'
          | 'sectionCoordinator';
        conflictingTarget?:
          | {
              /** @enum {string} */
              action: 'group';
              name: string;
            }
          | {
              /** @enum {string} */
              action: 'position';
              name: string;
            };
      };
    };
    'ImportReviewProposal.schedule.event_type': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'schedule.event_type';
      value: {
        typeId: string;
        name: string | null;
        conflictingTarget?: {
          name: string;
          color: string;
          tracksAttendance: boolean;
          defaultWeight: string | number;
          /** @enum {string} */
          productionRole: 'performance' | 'rehearsal' | 'standalone';
        };
      };
    };
    'ImportReviewProposal.schedule.production': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'schedule.production';
      value: {
        title: string;
        /** Format: date */
        startsOn: string;
        /** Format: date */
        endsOn: string;
        season?: string;
        /** @enum {string} */
        source?: 'monday' | 'choirgenius';
        events?: {
          /** Format: date */
          date: string;
          title: string;
          type: string;
          weight: string;
        }[];
      };
    };
    'ImportReviewProposal.schedule.weight_rules': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'schedule.weight_rules';
      value: {
        /** @enum {string} */
        preset: 'generic' | 'cantori';
      };
    };
    'ImportReviewProposal.schedule.unplaced_events': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'schedule.unplaced_events';
      value: {
        count: number;
      };
    };
    'ImportReviewProposal.auditions.result_label': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'auditions.result_label';
      value: {
        label: string;
        conflictingName?: string;
      };
    };
    'ImportReviewProposal.auditions.group_season': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'auditions.group_season';
      value: {
        groupTitle: string;
        seasonNames: string[];
        conflictingSeason?: string;
      };
    };
    'ImportReviewProposal.auditions.custom_fields': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'auditions.custom_fields';
      value: {
        website:
          | {
              /** @enum {string} */
              action: 'field';
              label: string;
            }
          | {
              /** @enum {string} */
              action: 'drop';
            };
        heard_about:
          | {
              /** @enum {string} */
              action: 'field';
              label: string;
            }
          | {
              /** @enum {string} */
              action: 'drop';
            };
      };
    };
    'ImportReviewProposal.rosters.status_label': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'rosters.status_label';
      value: {
        label: string;
        color: string | null;
        /** @enum {string} */
        conflict?: 'duplicate_name' | 'multiple_states';
      };
    };
    'ImportReviewProposal.rosters.partial_override': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'rosters.partial_override';
      value: {
        enabled: boolean;
        label: string;
      };
    };
    'ImportReviewProposal.attendance.unresolved_row': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'attendance.unresolved_row';
      value: {
        rowName: string;
        /** @enum {string} */
        resolution: 'resolved' | 'no_account' | 'ambiguous';
        cellCount: number;
        matches: {
          clusterKey: {
            /** Format: uuid */
            sourceId: string;
            type: string;
            id: string;
          };
          displayName: string;
        }[];
        conflict?: boolean;
      };
    };
    'ImportReviewProposal.rsvp.values': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'rsvp.values';
      value: {
        /** @enum {string} */
        preset: 'generic' | 'cantori';
      };
    };
    'ImportReviewProposal.attendance.values': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'attendance.values';
      value: {
        /** @enum {string} */
        preset: 'generic' | 'cantori';
        conflictingLeaveValue?: string;
      };
    };
    'ImportReviewProposal.attendance.skipped': {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      kind: 'attendance.skipped';
      value: {
        untracked: number;
        cancelled: number;
      };
    };
    'ImportReviewDefault.people.emails': {
      /** @enum {string} */
      kind: 'people.emails';
      /** @enum {string} */
      value: 'first';
    };
    'ImportReviewDefault.schedule.unplaced_events': {
      /** @enum {string} */
      kind: 'schedule.unplaced_events';
      value: {
        /** @enum {string} */
        action: 'standalone';
      };
    };
    'ImportReviewDefault.attendance.skipped': {
      /** @enum {string} */
      kind: 'attendance.skipped';
      value: {
        untracked: number;
        cancelled: number;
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
  startPasskeyRegistration: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description WebAuthn creation options. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['PasskeyCreationOptions'];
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
  listPasskeys: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Registered passkeys. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['PasskeySummary'][];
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
  finishPasskeyRegistration: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          response: {
            /** @enum {string} */
            type: 'public-key';
            id: string;
            rawId: string;
            /** @enum {string} */
            authenticatorAttachment?: 'platform' | 'cross-platform';
            clientExtensionResults: {
              appid?: boolean;
              credProps?: {
                rk?: boolean;
              };
              hmacCreateSecret?: boolean;
            };
            response: {
              clientDataJSON: string;
              attestationObject: string;
              authenticatorData?: string;
              transports?: (
                | 'ble'
                | 'cable'
                | 'hybrid'
                | 'internal'
                | 'nfc'
                | 'smart-card'
                | 'usb'
              )[];
              publicKeyAlgorithm?: number;
              publicKey?: string;
            };
          };
          name?: string;
        };
      };
    };
    responses: {
      /** @description The registered passkey. */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['PasskeySummary'];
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
  deletePasskey: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        passkeyId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Passkey removed. */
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
  startPasskeySignIn: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description WebAuthn request options. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['PasskeyRequestOptions'];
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
  finishPasskeySignIn: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          response: {
            /** @enum {string} */
            type: 'public-key';
            id: string;
            rawId: string;
            /** @enum {string} */
            authenticatorAttachment?: 'platform' | 'cross-platform';
            clientExtensionResults: {
              appid?: boolean;
              credProps?: {
                rk?: boolean;
              };
              hmacCreateSecret?: boolean;
            };
            response: {
              clientDataJSON: string;
              authenticatorData: string;
              signature: string;
              userHandle?: string;
            };
          };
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
  listSeasons: {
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
      /** @description Seasons in ID order. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SeasonsPage'];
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
  listProductions: {
    parameters: {
      query?: {
        /** @description Opaque cursor from the previous page. */
        cursor?: string;
        limit?: number;
        seasonId?: string;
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
      /** @description Productions in ID order. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ProductionsPage'];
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
  getProduction: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        productionId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Production with events in start time and ID order. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ProductionDetail'];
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
  listEvents: {
    parameters: {
      query: {
        /** @description Opaque cursor from the previous page. */
        cursor?: string;
        limit?: number;
        from: string;
        to: string;
        standalone?: 'true' | 'false';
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
      /** @description Events in ID order. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['EventsPage'];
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
  getEvent: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        eventId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Event details. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['EventDetail'];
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
  getProductionRoster: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        productionId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Roster and section definitions. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RosterView'];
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
  getProductionAttendance: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        productionId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description One cell per event in start time and ID order. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AttendanceGrid'];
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
  listReportSchedules: {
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
      /** @description Schedules. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['ReportSchedule'][];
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
  createReportSchedule: {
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
        'application/json': components['schemas']['ReportScheduleInput'];
      };
    };
    responses: {
      /** @description Created schedule. */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReportSchedule'];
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
  getReportSchedule: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        scheduleId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Schedule. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReportSchedule'];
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
  updateReportSchedule: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        scheduleId: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ReportScheduleInput'];
      };
    };
    responses: {
      /** @description Updated schedule. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReportSchedule'];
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
  deleteReportSchedule: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        scheduleId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Deleted schedule. */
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
  listReportKinds: {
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
      /** @description Registered kinds. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: {
              kind: string;
              parametersSchema: {
                [key: string]: unknown;
              };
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
  listReportRuns: {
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
        scheduleId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Runs. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['ReportRun'][];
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
  replayScheduledRun: {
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
        'application/json': components['schemas']['ReplayRequest'];
      };
    };
    responses: {
      /** @description Replay result in plan order. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReplayResult'];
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
  getPreRehearsalDashboard: {
    parameters: {
      query?: {
        eventId?: string;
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
      /** @description Expected attendance and response lists. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['PreRehearsalDashboard'];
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
  listAttendanceReportEvents: {
    parameters: {
      query?: {
        /** @description Opaque cursor from the previous page. */
        cursor?: string;
        limit?: number;
        period?: 'past' | 'upcoming';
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
      /** @description Event choices in ID order. Defaults to past events. Upcoming includes in-progress events. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AttendanceReportEventsPage'];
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
  listAttendancePolicyEnsembles: {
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
      /** @description Ensembles in the current organization, in ID order. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AttendancePolicyEnsemblesPage'];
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
  getAttendancePolicy: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        ensembleId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Attendance policy, or null if not configured. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            policy: components['schemas']['AttendancePolicy'] | null;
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
  putAttendancePolicy: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        ensembleId: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['AttendancePolicyInput'];
      };
    };
    responses: {
      /** @description Configured attendance policy. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            policy: components['schemas']['AttendancePolicy'];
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
  previewAttendanceCondition: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        eventId: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          expectedScope: {
            /** Format: uuid */
            ensembleId: string;
            /** @enum {string} */
            scope: 'production' | 'season' | 'rolling_window';
            windowDays: number | null;
          };
          position: number;
          condition: components['schemas']['AttendanceCondition'];
        };
      };
    };
    responses: {
      /** @description Step changes and comparison facts in expression order. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AttendanceConditionPreview'];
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
  previewAttendanceThresholds: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        eventId: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          thresholds: string[];
          expectedScope?: {
            /** Format: uuid */
            ensembleId: string;
            /** @enum {string} */
            scope: 'production' | 'season' | 'rolling_window';
            windowDays: number | null;
          };
        };
      };
    };
    responses: {
      /** @description Per-position changes in reached steps, as organization person IDs. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AttendanceThresholdPreview'];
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
  previewAttendancePolicyVersion: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        eventId: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          expectedScope: {
            /** Format: uuid */
            ensembleId: string;
            /** @enum {string} */
            scope: 'production' | 'season' | 'rolling_window';
            windowDays: number | null;
          };
          /** Format: uuid */
          versionId: string;
        };
      };
    };
    responses: {
      /** @description People entering or leaving each step across the two attendance scopes. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AttendanceVersionPreview'];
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
  listAttendancePolicyVersions: {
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
        ensembleId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Versions in ID order, including scheduled definitions. Effective rules may differ by production. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AttendancePolicyVersionsPage'];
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
  configureAttendancePolicyVersion: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        ensembleId: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['AttendancePolicyVersionInput'];
      };
    };
    responses: {
      /** @description Configuration result. A scheduled version may not be active yet. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            /** Format: uuid */
            ladderId: string;
            changed: boolean;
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
  getPipelineView: {
    parameters: {
      query?: {
        ensembleId?: string;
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
      /** @description Productions and ordered live audiences. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['PipelineView'];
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
  installPipelinePresets: {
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
          keys?: (
            | 'next_undecided'
            | 'returners'
            | 'joining_auditionees'
            | 'uncommitted_auditionees'
            | 'departures'
          )[];
        };
      };
    };
    responses: {
      /** @description Productions and ordered live audiences. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['PipelineView'];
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
  setPipelineSections: {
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
          sections: {
            /** Format: uuid */
            groupId: string;
            /** @enum {string} */
            emphasis: 'action' | 'info';
          }[];
        };
      };
    };
    responses: {
      /** @description Productions and ordered live audiences. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['PipelineView'];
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
  getRehearsalDebrief: {
    parameters: {
      query?: {
        eventId?: string;
        atRiskThreshold?: string;
        countProjected?: 'true' | 'false';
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
      /** @description Rehearsal attendance and production risk. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RehearsalDebrief'];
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
  installReminderPreset: {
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
          | {
              /** @enum {string} */
              preset: 'unanswered_rsvp_nag';
              overrides?: {
                /** Format: uuid */
                replyToPositionId?: string | null;
                active?: boolean;
                cadence?: {
                  weekdays: number[];
                  time: string;
                };
                contextEventTypeIds?: string[] | null;
              };
            }
          | {
              /** @enum {string} */
              preset: 'welcome_new' | 'welcome_returner';
              overrides?: {
                /** Format: uuid */
                replyToPositionId?: string | null;
                active?: boolean;
                offsetMinutes?: number;
                /** Format: uuid */
                ensembleId?: string | null;
              };
            };
      };
    };
    responses: {
      /** @description Installed preset. */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            rule: components['schemas']['ReminderRule'];
            template: components['schemas']['MessageTemplate'];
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
  listReminderRules: {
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
      /** @description Rules. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['ReminderRule'][];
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
  createReminderRule: {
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
        'application/json': components['schemas']['ReminderRuleInput'];
      };
    };
    responses: {
      /** @description Created rule. */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReminderRule'];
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
  getReminderRule: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        ruleId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Rule. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReminderRule'];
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
  updateReminderRule: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        ruleId: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ReminderRuleInput'];
      };
    };
    responses: {
      /** @description Updated rule. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReminderRule'];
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
  deleteReminderRule: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        ruleId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Deleted rule. */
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
  listReminderRuns: {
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
        ruleId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Runs. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['ReminderRun'][];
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
  listMessageTemplates: {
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
      /** @description Message templates. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['MessageTemplate'][];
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
  createMessageTemplate: {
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
        'application/json': components['schemas']['MessageTemplateInput'];
      };
    };
    responses: {
      /** @description Created message template. */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['MessageTemplate'];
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
  getMessageTemplate: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        templateId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Message template. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['MessageTemplate'];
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
  updateMessageTemplate: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        templateId: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          name: string;
          subject: string;
          body: string;
        };
      };
    };
    responses: {
      /** @description Updated message template. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['MessageTemplate'];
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
  deleteMessageTemplate: {
    parameters: {
      query?: never;
      header?: {
        /** @description Read-only org view for current admins. RFC 3339 with Z or a numeric offset, from 1970 through now. The response echoes UTC to microsecond precision. */
        'Tactus-As-Of'?: components['parameters']['TactusAsOf'];
      };
      path: {
        orgId: string;
        templateId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Deleted message template. */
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
  listMergeFieldCatalogs: {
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
      /** @description Catalogs for editor autocomplete. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['MergeFieldCatalog'][];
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
  previewMessageTemplate: {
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
        'application/json': components['schemas']['PreviewMessageTemplateInput'];
      };
    };
    responses: {
      /** @description Rendered message. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RenderedPreview'];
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
  testSendMessageTemplate: {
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
        'application/json': components['schemas']['PreviewMessageTemplateInput'];
      };
    };
    responses: {
      /** @description Sent to the author or captured for evaluation. */
      202: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            /** @enum {string} */
            outcome: 'sent' | 'captured';
            /** Format: uuid */
            capturedMailId: string | null;
          };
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
              /** @description Reject the save if the source no longer points to this ChoirGenius site. */
              expectedBaseUrl?: string;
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
          /** @default false */
          wipe?: boolean;
          confirmSlug?: string;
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
  listImportReviewClusters: {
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
        runId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Identity targets for local search by an administrator. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['ImportReviewCluster'][];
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
          | 'identity.unmatched'
          | 'structure.season_start'
          | 'structure.season'
          | 'people.emails'
          | 'structure.ensemble'
          | 'structure.voice_part'
          | 'structure.section_disagreement'
          | 'taxonomy.cg_label'
          | 'taxonomy.cg_subgroup'
          | 'taxonomy.monday_flag'
          | 'schedule.event_type'
          | 'schedule.production'
          | 'schedule.weight_rules'
          | 'schedule.unplaced_events'
          | 'auditions.result_label'
          | 'auditions.group_season'
          | 'auditions.custom_fields'
          | 'rosters.status_label'
          | 'rosters.partial_override'
          | 'attendance.unresolved_row'
          | 'rsvp.values'
          | 'attendance.values'
          | 'attendance.skipped';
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
            /** Format: uuid */
            reviewRevision: string | null;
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
          /**
           * Format: uuid
           * @description Reject the batch if this review pass is no longer current.
           */
          expectedReviewRevision?: string;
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
          /**
           * Format: uuid
           * @description Reject the batch if this review pass is no longer current.
           */
          expectedReviewRevision?: string;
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
