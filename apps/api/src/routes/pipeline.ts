import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  CommandForbidden,
  CommandNotFound,
  InstallPipelinePresetsInput,
  SetPipelineSectionsInput,
  installPipelinePresetsCommand,
  setPipelineSectionsCommand,
  runCommand,
} from '@tactus/commands';
import { PipelineView } from '@tactus/domain';
import {
  buildPipelineView,
  canViewPipeline,
  UnknownPipelineEnsemble,
} from '@tactus/notify';
import type { Context } from 'hono';
import { commandContext, type AppEnv } from '../context.ts';
import { createOrgRoute, OrgParams, ORG_PATH_PREFIX } from '../openapi.ts';
import { orgRead, requireOrg } from '../org.ts';
import { problemResponses } from '../problems.ts';

const path = `${ORG_PATH_PREFIX}reports/pipeline` as const;
const tags = ['reports'];
const responses = {
  200: {
    description: 'Productions and ordered live audiences.',
    content: {
      'application/json': {
        schema: z.object(PipelineView.shape).openapi('PipelineView'),
      },
    },
  },
  ...problemResponses,
};
const get = createOrgRoute({
  method: 'get',
  path,
  tags,
  responses,
  operationId: 'getPipelineView',
  summary: 'Read the next-production pipeline',
  request: {
    params: OrgParams,
    query: z.object({ ensembleId: z.uuid().optional() }),
  },
});
const install = createOrgRoute({
  method: 'post',
  path: `${path}/presets`,
  tags,
  responses,
  operationId: 'installPipelinePresets',
  summary: 'Append missing pipeline presets',
  request: {
    params: OrgParams,
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.strictObject(InstallPipelinePresetsInput.shape),
        },
      },
    },
  },
});
const set = createOrgRoute({
  method: 'put',
  path: `${path}/sections`,
  tags,
  responses,
  operationId: 'setPipelineSections',
  summary: 'Replace the ordered pipeline sections',
  request: {
    params: OrgParams,
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.strictObject(SetPipelineSectionsInput.shape),
        },
      },
    },
  },
});

async function view(c: Context<AppEnv>, ensembleId?: string) {
  const ctx = requireOrg(c);
  try {
    return await orgRead(c, null, (tx) =>
      buildPipelineView(tx, { ...ctx, orgId: ctx.org.id }, { ensembleId }),
    );
  } catch (error) {
    if (error instanceof UnknownPipelineEnsemble) throw new CommandNotFound();
    throw error;
  }
}

async function writeContext(c: Context<AppEnv>) {
  const ctx = requireOrg(c);
  await ctx.permissions.assert('admin:write');
  return { ...commandContext(ctx, ctx.org.id), source: 'admin' as const };
}

export function registerPipeline(app: OpenAPIHono<AppEnv>) {
  app.openapi(get, async (c) => {
    if (!(await canViewPipeline(requireOrg(c).permissions)))
      throw new CommandForbidden();
    return c.json(await view(c, c.req.valid('query').ensembleId), 200);
  });
  app.openapi(install, async (c) => {
    await runCommand(
      c.var.pool,
      await writeContext(c),
      installPipelinePresetsCommand,
      c.req.valid('json'),
    );
    return c.json(await view(c), 200);
  });
  app.openapi(set, async (c) => {
    await runCommand(
      c.var.pool,
      await writeContext(c),
      setPipelineSectionsCommand,
      c.req.valid('json'),
    );
    return c.json(await view(c), 200);
  });
}
