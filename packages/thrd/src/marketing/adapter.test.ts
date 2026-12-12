import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, beforeEach, expect, it } from 'vitest';
import fixture from '../../../../docs/fixtures/marketing-v1.json';
import { runCli } from '../cli.js';
import { ThreadsMCPServer } from '../server.js';
import { ThreadsSession } from '../session.js';
import { MarketingClient } from './adapter.js';

const session = new ThreadsSession({});
const scope = { workspaceId: fixture.workspace.id, accountId: fixture.account.accountId };
const [create, approve, schedule] = fixture.scenarios.publish.steps;
const [edit, conflict] = fixture.scenarios.editScheduledDraft.steps;
const requests: { path?: string; token?: string; body: unknown }[] = [];
const examples = new Map(
  [create, approve, schedule, edit, conflict].map((step) => [
    step.request.idempotencyKey,
    step.response,
  ])
);
const readExamples = {
  'workspace.status': {
    input: scope,
    output: { ok: true, account: fixture.account, permissions: fixture.grants[1].permissions },
  },
  'profile.read': {
    input: { workspaceId: scope.workspaceId, profileId: 'profile_an', version: 1 },
    output: { ok: true, profile: { profileId: 'profile_an', version: 1 } },
  },
  'draft.read': {
    input: { ...scope, draftId: 'draft_intro' },
    output: edit.response,
  },
  'report.read': {
    input: { ...scope, campaignId: fixture.campaign.campaignId },
    output: { ok: true, report: { connected: false, posts: [] } },
  },
  'experiment.report': {
    input: { ...scope, experimentId: 'experiment_an', weekStart: '2030-01-14' },
    output: { ok: true, report: { experimentId: 'experiment_an', variants: [] } },
  },
  'inbox.list': {
    input: scope,
    output: { ok: true, items: [], ideas: [] },
  },
} as const;
let adapter: MarketingClient;
let app: ReturnType<typeof createServer>;
let mcp: Client;

async function readJson(request: IncomingMessage) {
  let body = '';
  for await (const chunk of request.setEncoding('utf8')) body += chunk;
  return JSON.parse(body);
}

beforeEach(async () => {
  requests.length = 0;
  app = createServer(async (request, response) => {
    const body = await readJson(request);
    requests.push({ path: request.url, token: request.headers.authorization, body });
    const output = examples.get(body.idempotencyKey) ??
      readExamples[body.operation as keyof typeof readExamples]?.output ?? { ok: true, ...scope };
    response.writeHead(output.ok ? 200 : 409, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(output));
  });
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  const { port } = app.address() as AddressInfo;
  adapter = new MarketingClient({
    THRD_MARKETING_URL: `http://127.0.0.1:${port}`,
    THRD_MARKETING_TOKEN: 'agent-test-token',
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = new ThreadsMCPServer(adapter);
  mcp = new Client({ name: 'marketing-parity-test', version: '1.0.0' });
  await server.run(serverTransport);
  await mcp.connect(clientTransport);
});

afterEach(async () => {
  await mcp.close();
  await new Promise<void>((resolve, reject) =>
    app.close((error) => (error ? reject(error) : resolve()))
  );
});

async function cli(name: string, input: unknown) {
  return JSON.parse(
    await runCli(['marketing', name, '--input', JSON.stringify(input), '--json'], session, adapter)
  );
}

it.each([create, approve, schedule, edit, conflict])(
  'preserves request identity and response for $request.idempotencyKey',
  async ({ request, response }) => {
    const { operation, ...input } = request;
    const tool = `marketing_${operation.replace('.', '_')}`;
    const result = CallToolResultSchema.parse(await mcp.callTool({ name: tool, arguments: input }));
    expect(result.structuredContent).toEqual(response);
    expect(result.isError).toBe(!response.ok);
    expect(await cli(operation, input)).toEqual(response);
    const forwarded = {
      path: '/api/marketing/operations',
      token: 'Bearer agent-test-token',
      body: request,
    };
    expect(requests).toEqual([forwarded, forwarded]);
  }
);

it.each(Object.entries(readExamples))(
  'returns the same %s data via both adapters',
  async (operation, example) => {
    const result = CallToolResultSchema.parse(
      await mcp.callTool({
        name: `marketing_${operation.replace('.', '_')}`,
        arguments: example.input,
      })
    );
    expect(result.structuredContent).toEqual(example.output);
    expect(await cli(operation, example.input)).toEqual(example.output);
    expect(requests.map(({ body }) => body)).toEqual([
      { operation, ...example.input },
      { operation, ...example.input },
    ]);
  }
);

it('discovers scoped draft, profile, schedule and report tools without a local Threads client', async () => {
  const { tools } = await mcp.listTools();
  const names = tools.map(({ name }) => name);
  expect(names).toEqual(
    expect.arrayContaining([
      'marketing_workspace_status',
      'marketing_draft_read',
      'marketing_draft_list',
      'marketing_draft_cancel_schedule',
      'marketing_profile_read',
      'marketing_profile_list',
      'marketing_report_read',
      'marketing_experiment_report',
      'marketing_inbox_list',
    ])
  );
  expect(names).not.toContain('threads_create_thread');
  const createTool = tools.find(({ name }) => name === 'marketing_draft_create');
  expect(createTool?.inputSchema).toMatchObject({
    properties: {
      content: { type: 'object', required: ['objective', 'text'] },
      profile: { type: 'object', required: ['profileId', 'profileVersion'] },
    },
    required: expect.arrayContaining(['campaignId', 'idempotencyKey', 'content']),
    additionalProperties: false,
  });
  expect(createTool?.inputSchema.required).not.toContain('workspaceId');
  expect(createTool?.inputSchema.required).not.toContain('accountId');
});

it('returns the same input error without sending an invalid request', async () => {
  const input = { ...scope, draftId: 'draft_intro', actorId: 'pretend_owner' };
  const result = CallToolResultSchema.parse(
    await mcp.callTool({ name: 'marketing_draft_read', arguments: input })
  );
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
  expect(await cli('draft.read', input)).toEqual(result.structuredContent);
  expect(requests).toEqual([]);
});
