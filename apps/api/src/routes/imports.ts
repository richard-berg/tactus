import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  cancelImportRunCommand,
  checkImportSourceCommand,
  CommandError,
  CommandInputError,
  CommandRejected,
  commitImportRunCommand,
  createImportSourceCommand,
  deleteImportSourceCommand,
  ensureImportProfileCommand,
  recordImportDecisionsCommand,
  resetImportDecisionsCommand,
  runCommand,
  setImportSourceSecretCommand,
  sourceSecretMatches,
  startImportRunCommand,
  updateImportSourceCommand,
  type CommandDefinition,
  type ImportRegistry,
} from '@tactus/commands';
import {
  CONNECTOR_KINDS,
  EnsureImportProfileInput,
  ImportConnectors,
  ImportCredentials,
  ImportCredentialsBody,
  importDecisionBatch,
  importPage,
  ImportProfile,
  ImportReviewCluster,
  ImportReviewClustersQuery,
  ImportReviewQuery,
  importReviewSchemas,
  ImportRun,
  ImportRunsQuery,
  ImportRunSummary,
  importSourceSchemas,
  RecordImportDecisionsInput,
  ResetImportDecisionsBody,
  sameChoirGeniusSite,
  StartImportRunInput,
  taggedImportValue,
} from '@tactus/domain';
import {
  defaultImportRegistration,
  importSchemaRegistry,
  type ImportApiRegistration,
} from '@tactus/import/api';
import type { SecretWriter } from '@tactus/secrets';
import type { Context } from 'hono';
import { commandContext, type AppEnv } from '../context.ts';
import { createOrgRoute, OrgParams, ORG_PATH_PREFIX } from '../openapi.ts';
import { orgRead, requireOrg } from '../org.ts';
import { problemResponses } from '../problems.ts';
import {
  checkReviewIds,
  credentialTarget,
  firstRow,
  lockCurrentSecretRef,
  readProfile,
  readReviewClusters,
  readReviews,
  readRun,
  readRuns,
  readSources,
  sourceConnector,
} from './import-reads.ts';

const path = `${ORG_PATH_PREFIX}imports` as const;
const sourcePath = `${path}/sources/{sourceId}` as const;
const runPath = `${path}/runs/{runId}` as const;
const tags = ['imports'];
const sourceParams = OrgParams.extend({ sourceId: z.uuid().toLowerCase() });
const runParams = OrgParams.extend({ runId: z.uuid().toLowerCase() });
const accepted = { 202: { description: 'Accepted.' }, ...problemResponses };

function json<T extends z.ZodType>(schema: T) {
  return { 'application/json': { schema } };
}
function body<T extends z.ZodType>(schema: T) {
  return { required: true as const, content: json(schema) };
}
function named<T extends z.ZodType>(name: string, schema: T) {
  return schema.clone().openapi(name);
}

// Never send a ZodError containing database values to the reporter.
function checked<T>(schema: z.ZodType<T>, row: unknown) {
  const parsed = schema.safeParse(row);
  if (!parsed.success) throw new Error('Invalid stored import data');
  return parsed.data;
}

// Database diagnostics can contain a failed query's parameters, including the ref.
function credentialUpdateFailure(error: unknown) {
  return error instanceof CommandError
    ? error
    : new Error('Import credential update failed');
}

function httpRegistry(registration: ImportApiRegistration): ImportRegistry {
  const registry = importSchemaRegistry(registration);
  // Keep the item-specific validation and zero-based failure index inside
  // import.record_decisions. Only its untagged answer belongs in storage.
  const decisions = new Map(
    [...registry.decisions].map(
      ([kind, schema]) =>
        [
          kind,
          (fallback: unknown, proposal: unknown) =>
            taggedImportValue(
              kind,
              typeof schema === 'function'
                ? schema(fallback, proposal)
                : schema,
            ).transform(({ value }) => value),
        ] as const,
    ),
  );
  return { ...registry, decisions };
}

export function registerImports(
  app: OpenAPIHono<AppEnv>,
  registration = defaultImportRegistration(),
  writer?: SecretWriter,
) {
  const imports = httpRegistry(registration);
  const sources = importSourceSchemas(imports.configurations, named);
  const kinds = registration.stages.flatMap((stage) => stage.kinds);
  const reviews = importReviewSchemas(kinds, named);
  const byKind = new Map(kinds.map((kind) => [kind.kind, kind]));
  const profile = named('ImportProfile', ImportProfile);
  const run = named('ImportRun', ImportRun);
  const reviewPage = importPage(reviews.item).extend({
    reviewRevision: z.uuid().nullable(),
  });
  const clusterPage = importPage(
    named('ImportReviewCluster', ImportReviewCluster),
  );
  app.openAPIRegistry.register('ImportDecisionValue', reviews.value);
  // The command validates this union against the actual item under lock.
  const decisions = RecordImportDecisionsInput.omit({ runId: true }).extend({
    decisions: importDecisionBatch(
      z.unknown().nonoptional().openapi('ImportDecisionValue'),
    ),
  });

  async function write<I, O>(
    c: Context<AppEnv>,
    command: CommandDefinition<string, I, O>,
    input: unknown,
  ) {
    const ctx = requireOrg(c);
    await ctx.permissions.assert('admin:write');
    return runCommand(
      c.var.pool,
      { ...commandContext(ctx, ctx.org.id), source: 'admin', imports },
      command,
      input,
    );
  }

  async function showSource(c: Context<AppEnv>, sourceId: string) {
    const { org } = requireOrg(c);
    const rows = await orgRead(c, 'admin:read', (db) =>
      readSources(db, org.id, imports, sourceId),
    );
    return checked(sources.source, firstRow(rows));
  }

  async function showRun(c: Context<AppEnv>, runId: string) {
    const { org } = requireOrg(c);
    return checked(
      run,
      await orgRead(c, 'admin:read', (db) => readRun(db, org.id, runId)),
    );
  }

  async function destroy(
    c: Context<AppEnv>,
    sourceId: string,
    ref: string | null,
  ) {
    if (ref === null) return;
    try {
      if (!writer || !sourceSecretMatches(sourceId, ref))
        throw new Error('Invalid import secret');
      await writer.destroy(ref);
    } catch {
      c.var.ctx.log.warn('import credential cleanup failed');
    }
  }

  async function reconcileCredentials(
    c: Context<AppEnv>,
    sourceId: string,
    ...candidates: (string | null)[]
  ) {
    // A lost COMMIT reply is indistinguishable from rollback to the caller.
    // Wait for the source lock in a fresh transaction before doing any cleanup.
    const { org } = requireOrg(c);
    let current: string | null;
    try {
      current = await orgRead(c, 'admin:write', (db) =>
        lockCurrentSecretRef(db, org.id, sourceId),
      );
    } catch {
      c.var.ctx.log.warn('import credential cleanup failed');
      return;
    }
    // A later replacement or deletion can already have detached every candidate.
    // The store always creates fresh refs and destruction is idempotent.
    for (const ref of new Set(candidates)) {
      if (ref !== current) await destroy(c, sourceId, ref);
    }
  }

  app.openapi(
    createOrgRoute({
      method: 'get',
      path: `${path}/profile`,
      operationId: 'getImportProfile',
      tags,
      summary: 'Read the import profile',
      request: { params: OrgParams },
      responses: {
        200: { description: 'Import profile.', content: json(profile) },
        ...problemResponses,
      },
    }),
    async (c) => {
      const { org } = requireOrg(c);
      return c.json(
        await orgRead(c, 'admin:read', (db) => readProfile(db, org.id)),
        200,
      );
    },
  );

  app.openapi(
    createOrgRoute({
      method: 'put',
      path: `${path}/profile`,
      operationId: 'putImportProfile',
      tags,
      summary: 'Create or update the import profile',
      request: { params: OrgParams, body: body(EnsureImportProfileInput) },
      responses: {
        200: { description: 'Saved profile.', content: json(profile) },
        ...problemResponses,
      },
    }),
    async (c) => {
      const input = c.req.valid('json');
      const { profileId } = await write(c, ensureImportProfileCommand, input);
      return c.json({ id: profileId, preset: input.preset }, 200);
    },
  );

  app.openapi(
    createOrgRoute({
      method: 'get',
      path: `${path}/connectors`,
      operationId: 'listImportConnectors',
      tags,
      summary: 'List connectors and their org flags',
      request: { params: OrgParams },
      responses: {
        200: {
          description: 'Import connectors.',
          content: json(ImportConnectors),
        },
        ...problemResponses,
      },
    }),
    async (c) => {
      const { org, permissions } = requireOrg(c);
      await permissions.assert('admin:read');
      return c.json(
        {
          items: CONNECTOR_KINDS.map((connector) => ({
            connector,
            enabled: imports.connectorEnabled(org.id, connector),
          })),
        },
        200,
      );
    },
  );

  app.openapi(
    createOrgRoute({
      method: 'get',
      path: `${path}/sources`,
      operationId: 'listImportSources',
      tags,
      summary: 'List configured sources and connection status',
      request: { params: OrgParams },
      responses: {
        200: {
          description: 'Sources without credentials or references.',
          content: json(z.object({ items: z.array(sources.source) })),
        },
        ...problemResponses,
      },
    }),
    async (c) => {
      const { org } = requireOrg(c);
      const rows = await orgRead(c, 'admin:read', (db) =>
        readSources(db, org.id, imports),
      );
      return c.json(
        { items: rows.map((row) => checked(sources.source, row)) },
        200,
      );
    },
  );

  app.openapi(
    createOrgRoute({
      method: 'post',
      path: `${path}/sources`,
      operationId: 'createImportSource',
      tags,
      summary: 'Configure an import source',
      request: { params: OrgParams, body: body(sources.create) },
      responses: {
        201: { description: 'Created source.', content: json(sources.source) },
        ...problemResponses,
      },
    }),
    async (c) => {
      const { sourceId } = await write(
        c,
        createImportSourceCommand,
        c.req.valid('json'),
      );
      return c.json(await showSource(c, sourceId), 201);
    },
  );

  app.openapi(
    createOrgRoute({
      method: 'patch',
      path: sourcePath,
      operationId: 'updateImportSource',
      tags,
      summary: 'Edit a source label or configuration',
      request: { params: sourceParams, body: body(sources.update) },
      responses: {
        200: { description: 'Updated source.', content: json(sources.source) },
        ...problemResponses,
      },
    }),
    async (c) => {
      const { sourceId } = c.req.valid('param');
      const input = c.req.valid('json');
      if (input.config !== undefined) {
        const { org } = requireOrg(c);
        const connector = await orgRead(c, 'admin:write', (db) =>
          sourceConnector(db, org.id, sourceId),
        );
        const config = imports.configurations.get(connector);
        if (config && !config.safeParse(input.config).success)
          throw new CommandInputError([
            { path: ['config'], code: 'invalid_value' },
          ]);
      }
      await write(c, updateImportSourceCommand, { sourceId, ...input });
      return c.json(await showSource(c, sourceId), 200);
    },
  );

  app.openapi(
    createOrgRoute({
      method: 'put',
      path: `${sourcePath}/credentials`,
      operationId: 'putImportSourceCredentials',
      tags,
      summary: 'Replace write-only credentials and queue a connection check',
      request: { params: sourceParams, body: body(ImportCredentialsBody) },
      responses: {
        204: { description: 'Credentials replaced.' },
        ...problemResponses,
      },
    }),
    async (c) => {
      const { org } = requireOrg(c);
      const { sourceId } = c.req.valid('param');
      const expected = await orgRead(c, 'admin:write', (db) =>
        credentialTarget(db, org.id, sourceId),
      );
      const { connector } = expected;
      // A site can change while the form is open, before credentialTarget
      // runs. Keep the caller's precondition out of the stored credentials.
      const { expectedBaseUrl, ...value } = {
        expectedBaseUrl: undefined,
        ...c.req.valid('json'),
      };
      const credentials = ImportCredentials[connector].safeParse(value);
      if (!credentials.success)
        throw new CommandInputError([{ path: [], code: 'invalid_value' }]);
      if (!imports.connectorEnabled(org.id, connector))
        throw new CommandRejected('connector_disabled');
      if (
        expectedBaseUrl !== undefined &&
        !sameChoirGeniusSite({ baseUrl: expectedBaseUrl }, expected.config)
      )
        throw new CommandRejected('source_changed');
      if (!writer) throw new Error('Import secret store unavailable');
      let secretRef: string;
      try {
        secretRef = await writer.put({
          orgId: org.id,
          name: 'import-' + sourceId,
          value: JSON.stringify(credentials.data),
        });
      } catch {
        throw new Error('Import credential storage failed');
      }
      let previous: string | null;
      try {
        ({ previousSecretRef: previous } = await write(
          c,
          setImportSourceSecretCommand,
          { sourceId, secretRef, expected },
        ));
      } catch (error) {
        await reconcileCredentials(c, sourceId, expected.secretRef, secretRef);
        throw credentialUpdateFailure(error);
      }
      await destroy(c, sourceId, previous);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createOrgRoute({
      method: 'post',
      path: `${sourcePath}/check`,
      operationId: 'checkImportSource',
      tags,
      summary: 'Queue a connection check',
      request: { params: sourceParams },
      responses: accepted,
    }),
    async (c) => {
      await write(c, checkImportSourceCommand, {
        sourceId: c.req.valid('param').sourceId,
      });
      return c.body(null, 202);
    },
  );

  app.openapi(
    createOrgRoute({
      method: 'delete',
      path: sourcePath,
      operationId: 'deleteImportSource',
      tags,
      summary: 'Remove a source and destroy its credentials',
      request: { params: sourceParams },
      responses: {
        204: { description: 'Source removed.' },
        ...problemResponses,
      },
    }),
    async (c) => {
      const { org } = requireOrg(c);
      const { sourceId } = c.req.valid('param');
      const { secretRef } = await orgRead(c, 'admin:write', (db) =>
        credentialTarget(db, org.id, sourceId),
      );
      let deleted;
      try {
        deleted = await write(c, deleteImportSourceCommand, {
          sourceId,
          expectedSecretRef: secretRef,
        });
      } catch (error) {
        // A rejected deletion created no secret. Only an uncertain outcome
        // needs a fresh transaction to check whether the old one detached.
        if (!(error instanceof CommandError) && secretRef !== null)
          await reconcileCredentials(c, sourceId, secretRef);
        throw credentialUpdateFailure(error);
      }
      await destroy(c, sourceId, deleted.previousSecretRef);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createOrgRoute({
      method: 'get',
      path: `${path}/runs`,
      operationId: 'listImportRuns',
      tags,
      summary: 'List import runs, newest first',
      request: { params: OrgParams, query: ImportRunsQuery },
      responses: {
        200: {
          description: 'Run history.',
          content: json(
            importPage(named('ImportRunSummary', ImportRunSummary)),
          ),
        },
        ...problemResponses,
      },
    }),
    async (c) => {
      const { org } = requireOrg(c);
      const query = c.req.valid('query');
      return c.json(
        await orgRead(c, 'admin:read', (db) => readRuns(db, org.id, query)),
        200,
      );
    },
  );

  app.openapi(
    createOrgRoute({
      method: 'post',
      path: `${path}/runs`,
      operationId: 'startImportRun',
      tags,
      summary: 'Start an evaluation import',
      request: { params: OrgParams, body: body(StartImportRunInput) },
      responses: {
        201: { description: 'Created run.', content: json(run) },
        ...problemResponses,
      },
    }),
    async (c) => {
      const { runId } = await write(
        c,
        startImportRunCommand,
        c.req.valid('json'),
      );
      return c.json(await showRun(c, runId), 201);
    },
  );

  app.openapi(
    createOrgRoute({
      method: 'get',
      path: runPath,
      operationId: 'getImportRun',
      tags,
      summary: 'Read progress and counts for one import run',
      request: { params: runParams },
      responses: {
        200: {
          description: 'Poll every two seconds during an active run.',
          content: json(run),
        },
        ...problemResponses,
      },
    }),
    async (c) => c.json(await showRun(c, c.req.valid('param').runId), 200),
  );

  app.openapi(
    createOrgRoute({
      method: 'get',
      path: `${runPath}/review-clusters`,
      operationId: 'listImportReviewClusters',
      tags,
      summary: 'Page through available identity clusters for this import',
      request: { params: runParams, query: ImportReviewClustersQuery },
      responses: {
        200: {
          description: 'Identity targets for local search by an administrator.',
          content: json(clusterPage),
        },
        ...problemResponses,
      },
    }),
    async (c) => {
      const { org } = requireOrg(c);
      const { runId } = c.req.valid('param');
      const query = c.req.valid('query');
      const page = await orgRead(c, 'admin:read', (db) =>
        readReviewClusters(db, org.id, runId, query),
      );
      return c.json(checked(clusterPage, page), 200);
    },
  );

  app.openapi(
    createOrgRoute({
      method: 'get',
      path: `${runPath}/review-items`,
      operationId: 'listImportReviewItems',
      tags,
      summary: 'Page through review proposals in import order',
      request: {
        params: runParams,
        query: ImportReviewQuery.extend({
          kind: reviews.item.shape.kind.optional(),
        }),
      },
      responses: {
        200: {
          description: 'Proposals and matching saved answers.',
          content: json(reviewPage),
        },
        ...problemResponses,
      },
    }),
    async (c) => {
      const { org } = requireOrg(c);
      const { runId } = c.req.valid('param');
      const query = c.req.valid('query');
      const page = await orgRead(c, 'admin:read', (db) =>
        readReviews(db, org.id, runId, query),
      );
      return c.json(checked(reviewPage, page), 200);
    },
  );

  app.openapi(
    createOrgRoute({
      method: 'post',
      path: `${runPath}/decisions`,
      operationId: 'recordImportDecisions',
      tags,
      summary: 'Record a batch of review answers and repeat mapping',
      request: { params: runParams, body: body(decisions) },
      responses: accepted,
    }),
    async (c) => {
      const { org } = requireOrg(c);
      const { runId } = c.req.valid('param');
      const input = c.req.valid('json');
      await orgRead(c, 'admin:write', (db) =>
        checkReviewIds(
          db,
          org.id,
          runId,
          input.decisions.map((d) => d.reviewItemId),
          input.decisions.flatMap(({ value }) => {
            const parsed = reviews.value.safeParse(value);
            if (!parsed.success) return [];
            return (
              byKind.get(parsed.data.kind)?.sourceIds?.(parsed.data.value) ?? []
            );
          }),
        ),
      );
      await write(c, recordImportDecisionsCommand, { ...input, runId });
      return c.body(null, 202);
    },
  );

  app.openapi(
    createOrgRoute({
      method: 'post',
      path: `${runPath}/decisions/reset`,
      operationId: 'resetImportDecisions',
      tags,
      summary: 'Remove saved answers and repeat mapping',
      request: { params: runParams, body: body(ResetImportDecisionsBody) },
      responses: accepted,
    }),
    async (c) => {
      const { org } = requireOrg(c);
      const { runId } = c.req.valid('param');
      const input = c.req.valid('json');
      await orgRead(c, 'admin:write', (db) =>
        checkReviewIds(db, org.id, runId, input.reviewItemIds),
      );
      await write(c, resetImportDecisionsCommand, { ...input, runId });
      return c.body(null, 202);
    },
  );

  app.openapi(
    createOrgRoute({
      method: 'post',
      path: `${runPath}/commit`,
      operationId: 'commitImportRun',
      tags,
      summary: 'Commit a reviewed import',
      request: { params: runParams },
      responses: accepted,
    }),
    async (c) => {
      const { org } = requireOrg(c);
      const { runId } = c.req.valid('param');
      // The command checks evaluation status before locking the run.
      await orgRead(c, 'admin:write', (db) => readRun(db, org.id, runId));
      await write(c, commitImportRunCommand, { runId });
      return c.body(null, 202);
    },
  );

  app.openapi(
    createOrgRoute({
      method: 'post',
      path: `${runPath}/cancel`,
      operationId: 'cancelImportRun',
      tags,
      summary: 'Cancel an active import before it starts committing',
      request: { params: runParams },
      responses: accepted,
    }),
    async (c) => {
      await write(c, cancelImportRunCommand, {
        runId: c.req.valid('param').runId,
      });
      return c.body(null, 202);
    },
  );
}
