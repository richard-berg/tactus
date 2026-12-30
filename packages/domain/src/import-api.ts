// HTTP contracts for the admin import wizard. The importing app supplies the same
// connector and stage schemas as the command registry, without a worker dependency.
import { z } from 'zod';
import {
  ChoirGeniusConfig,
  ChoirGeniusCredentials,
} from './import-choirgenius.ts';
import { MondayConfig, MondayCredentials } from './import-monday.ts';
import {
  CONNECTION_STATUSES,
  CONNECTOR_KINDS,
  CreateImportSourceInput,
  EnsureImportProfileInput,
  IMPORT_ERROR_CODES,
  IMPORT_RUN_MODES,
  IMPORT_RUN_STATUSES,
  ImportClusterPreview,
  ImportRunCounts,
  ImportRunProgress,
  ResetImportDecisionsInput,
  REVIEW_ITEM_STATUSES,
  UpdateImportSourceInput,
  type ConnectorKind,
} from './import.ts';

const id = z.uuid();
const instant = z.iso.datetime();
export const ImportProfile = EnsureImportProfileInput.extend({ id });
export const ImportConnectors = z.strictObject({
  items: z.array(
    z.strictObject({
      connector: z.enum(CONNECTOR_KINDS),
      enabled: z.boolean(),
    }),
  ),
});

export const ImportConfigSchemas = {
  choirgenius: ChoirGeniusConfig,
  monday: MondayConfig,
} satisfies Record<ConnectorKind, z.ZodType>;

const secret = { writeOnly: true, format: 'password' };
export const ImportCredentials = {
  choirgenius: ChoirGeniusCredentials.extend({
    username: ChoirGeniusCredentials.shape.username.meta(secret),
    password: ChoirGeniusCredentials.shape.password.meta(secret),
  }),
  monday: MondayCredentials.extend({
    token: MondayCredentials.shape.token.meta(secret),
  }),
} satisfies Record<ConnectorKind, z.ZodType>;
export const ImportCredentialsBody = z.union([
  ImportCredentials.choirgenius.extend({
    expectedBaseUrl: ChoirGeniusConfig.shape.baseUrl.optional().meta({
      description:
        'Reject the save if the source no longer points to this ChoirGenius site.',
      writeOnly: true,
    }),
  }),
  ImportCredentials.monday,
]);

const cursor = z.uuidv7();
export const ImportRunSummary = z.strictObject({
  id,
  status: z.enum(IMPORT_RUN_STATUSES),
  mode: z.enum(IMPORT_RUN_MODES),
  autoCommit: z.boolean(),
  wipe: z.boolean(),
  wipedAt: instant.nullable(),
  /** A committed run, or a failure with a committed batch that still exists. */
  requiresWipe: z.boolean().optional(),
  startedAt: instant,
  finishedAt: instant.nullable(),
  errorCode: z.enum(IMPORT_ERROR_CODES).nullable(),
});
export const ImportRun = ImportRunSummary.extend({
  progress: ImportRunProgress,
  counts: ImportRunCounts,
});
export const ImportRunsQuery = z.object({
  cursor: cursor.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(50),
});
export const ImportReviewCluster = ImportClusterPreview.extend({ id });
export const ImportReviewClustersQuery = z.object({
  cursor: cursor.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export const ImportReviewQuery = ImportReviewClustersQuery.extend({
  kind: z.string().min(1).optional(),
  status: z.enum(REVIEW_ITEM_STATUSES).optional(),
});
export const ResetImportDecisionsBody = ResetImportDecisionsInput.omit({
  runId: true,
});
export function importPage<T extends z.ZodType>(item: T) {
  return z.strictObject({
    items: z.array(item),
    nextCursor: cursor.nullable(),
  });
}

// The API names alternatives for OpenAPI discriminators. Keep the domain package client-safe.
type NameSchema = <T extends z.ZodType>(name: string, schema: T) => T;

export function importSourceSchemas(
  configurations: ReadonlyMap<ConnectorKind, z.ZodType>,
  named: NameSchema,
) {
  // A fixture app may substitute a connector or register only a subset.
  const config = (connector: ConnectorKind) =>
    configurations.get(connector) ?? ImportConfigSchemas[connector];
  function sourceConfig(connector: ConnectorKind) {
    const schema = config(connector);
    // Responses include both board patterns and the column map even when
    // callers omit them. Keep the defaults optional on requests.
    return schema === MondayConfig
      ? MondayConfig.meta({ required: Object.keys(MondayConfig.shape) })
      : schema;
  }
  const create = (connector: ConnectorKind) =>
    named(
      'CreateImportSource.' + connector,
      CreateImportSourceInput.extend({
        connector: z.literal(connector),
        config: config(connector),
      }),
    );
  const source = (connector: ConnectorKind) =>
    named(
      'ImportSource.' + connector,
      z.strictObject({
        id,
        connector: z.literal(connector),
        label: z.string(),
        config: sourceConfig(connector),
        hasCredentials: z.boolean(),
        connectionStatus: z.enum(CONNECTION_STATUSES),
        connectionCheckedAt: instant.nullable(),
        lastFetchedAt: instant.nullable(),
        connectorEnabled: z.boolean(),
      }),
    );
  return {
    create: z.discriminatedUnion('connector', [
      create('choirgenius'),
      create('monday'),
    ]),
    update: UpdateImportSourceInput.omit({ sourceId: true }).extend({
      config: z.union([config('choirgenius'), config('monday')]).optional(),
    }),
    source: named(
      'ImportSource',
      z.discriminatedUnion('connector', [
        source('choirgenius'),
        source('monday'),
      ]),
    ),
  };
}

interface ReviewSchemas {
  kind: string;
  proposal: z.ZodType;
  value: z.ZodType;
  readOnly?: boolean;
}

// Stored answers may be scalars, arrays or objects. Tag each on the wire and
// require the tag to agree with the kind of the locked item on submission.
export function taggedImportValue(kind: string, value: z.ZodType) {
  return z.strictObject({ kind: z.literal(kind), value });
}

export function importReviewSchemas(
  kinds: readonly ReviewSchemas[],
  named: NameSchema,
) {
  const tagged = (
    field: 'value' | 'proposal',
    name: string,
    [first, ...rest]: readonly ReviewSchemas[],
  ) => {
    if (!first) throw new Error('Missing import review schemas');
    const option = (k: ReviewSchemas) =>
      named(name + '.' + k.kind, taggedImportValue(k.kind, k[field]));
    return named(
      name,
      z.discriminatedUnion('kind', [option(first), ...rest.map(option)]),
    );
  };
  const proposal = tagged('proposal', 'ImportReviewProposal', kinds);
  const value = tagged(
    'value',
    'ImportDecisionValue',
    kinds.filter((k) => !k.readOnly),
  );
  // A display-only fallback belongs in responses, never in decision requests.
  const readOnly = kinds
    .filter((k) => k.readOnly)
    .map((k) =>
      named(
        'ImportReviewDefault.' + k.kind,
        taggedImportValue(k.kind, k.value),
      ),
    );
  const item = named(
    'ReviewItem',
    z.strictObject({
      id,
      kind: z.enum(kinds.map((k) => k.kind)),
      blocking: z.boolean(),
      status: z.enum(REVIEW_ITEM_STATUSES),
      proposal,
      defaultValue: readOnly.length ? z.union([value, ...readOnly]) : value,
      decidedValue: value.optional(),
      changedSinceDecision: z.boolean(),
    }),
  );
  return { value, item };
}
