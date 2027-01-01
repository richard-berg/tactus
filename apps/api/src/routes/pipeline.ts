import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  CommandForbidden,
  InstallPipelinePresetsInput,
  SetPipelineSectionsInput,
  installPipelinePresetsCommand,
  readPipelineView,
  setPipelineSectionsCommand,
  runCommand,
} from '@tactus/commands';
import { PipelineView } from '@tactus/domain';
import { canViewPipeline } from '@tactus/notify';
import type { AppEnv } from '../context.ts';
import {
  createOrgRoute,
  OrgParams,
  ORG_PATH_PREFIX,
  jsonBody,
  okResponses,
} from '../openapi.ts';
import { orgRead, orgWriteContext, requireOrg } from '../org.ts';

const path = `${ORG_PATH_PREFIX}reports/pipeline` as const;
const tags = ['reports'];
const responses = okResponses(
  z.object(PipelineView.shape).openapi('PipelineView'),
  'Productions and ordered live audiences.',
);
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
    body: jsonBody(z.strictObject(InstallPipelinePresetsInput.shape)),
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
    body: jsonBody(z.strictObject(SetPipelineSectionsInput.shape)),
  },
});

export function registerPipeline(app: OpenAPIHono<AppEnv>) {
  app.openapi(get, async (c) => {
    const ctx = requireOrg(c);
    if (!(await canViewPipeline(ctx.permissions))) throw new CommandForbidden();
    const view = await orgRead(c, null, (tx) =>
      readPipelineView(tx, { ...ctx, orgId: ctx.org.id }, c.req.valid('query')),
    );
    return c.json(view, 200);
  });
  app.openapi(install, async (c) => {
    const { view } = await runCommand(
      c.var.pool,
      await orgWriteContext(c, 'admin:write'),
      installPipelinePresetsCommand,
      c.req.valid('json'),
    );
    return c.json(view, 200);
  });
  app.openapi(set, async (c) => {
    const { view } = await runCommand(
      c.var.pool,
      await orgWriteContext(c, 'admin:write'),
      setPipelineSectionsCommand,
      c.req.valid('json'),
    );
    return c.json(view, 200);
  });
}
