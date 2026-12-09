import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import axios, { AxiosError, type AxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { describeCliFailure, runCli } from './cli.js';
import { ThreadsMCPServer } from './server.js';
import { ThreadsSession } from './session.js';

const session = new ThreadsSession({ THREADS_ACCESS_TOKEN: 'test-token', THREADS_USER_ID: '123' });
const profile = { id: '123', username: 'tester' };
const post = {
  id: '456',
  media_product_type: 'THREADS',
  media_type: 'TEXT_POST',
  permalink: 'https://threads.net/@tester/post/post-id',
  timestamp: '2026-01-01T00:00:00Z',
};
const insights = [{ name: 'views', period: 'lifetime', values: [{ value: 100 }] }];
const replies = { data: [{ id: '789', text: 'Thanks!' }] };
const conversation = { data: [{ id: '456' }, ...replies.data] };
const published = { id: 'published-post' };
const graphResponses = new Map<string, unknown>([
  ['/123', profile],
  ['/123/threads', { data: [post] }],
  ['/456', post],
  ['/456/insights', { data: insights }],
  ['/123/threads_insights', { data: insights }],
  ['/456/replies', replies],
  ['/456/conversation', conversation],
  ['/123/threads_publish', published],
]);
const requests: Pick<AxiosRequestConfig, 'method' | 'url' | 'params'>[] = [];
const createAxios = axios.create.bind(axios);

beforeEach(() => {
  requests.length = 0;
  vi.spyOn(axios, 'create').mockImplementation((config) =>
    createAxios({
      ...config,
      adapter: async (request) => {
        const { method, url, params } = request;
        requests.push({ method, url, params });
        const data =
          method === 'post' && url === '/123/threads'
            ? { id: 'media-container' }
            : graphResponses.get(url ?? '');
        if (!data) throw new Error(`Unexpected Graph request: ${method} ${url}`);
        return { config: request, status: 200, statusText: 'OK', headers: {}, data };
      },
    })
  );
});

afterEach(() => vi.restoreAllMocks());

interface OperationExample {
  tool: string;
  cli: string[];
  arguments?: Record<string, unknown>;
  result: unknown;
  request: { method: string; url: string; params?: Record<string, unknown> };
}

const examples: OperationExample[] = [
  {
    tool: 'threads_get_profile',
    cli: ['profile'],
    result: profile,
    request: { method: 'get', url: '/123' },
  },
  {
    tool: 'threads_get_threads',
    cli: ['posts', 'list', '--limit', '5', '--fields', 'id,media_type'],
    arguments: { limit: 5, fields: ['id', 'media_type'] },
    result: [post],
    request: { method: 'get', url: '/123/threads', params: { limit: 5, fields: 'id,media_type' } },
  },
  {
    tool: 'threads_get_thread',
    cli: ['posts', 'get', '456', '--fields=id,permalink'],
    arguments: { threadId: '456', fields: ['id', 'permalink'] },
    result: post,
    request: { method: 'get', url: '/456', params: { fields: 'id,permalink' } },
  },
  {
    tool: 'threads_create_thread',
    cli: [
      'posts',
      'create',
      '--text',
      'Hello Threads',
      '--image-url',
      'https://example.com/image.png',
    ],
    arguments: { text: 'Hello Threads', imageUrl: 'https://example.com/image.png' },
    result: published,
    request: {
      method: 'post',
      url: '/123/threads',
      params: {
        text: 'Hello Threads',
        media_type: 'IMAGE',
        image_url: 'https://example.com/image.png',
      },
    },
  },
  {
    tool: 'threads_get_insights',
    cli: ['insights', '--metrics', 'views,likes', '--since', '1767225600', '--until', '1767312000'],
    arguments: { metrics: ['views', 'likes'], since: 1767225600, until: 1767312000 },
    result: insights,
    request: {
      method: 'get',
      url: '/123/threads_insights',
      params: { metric: 'views,likes', since: 1767225600, until: 1767312000 },
    },
  },
  {
    tool: 'threads_get_insights',
    cli: ['insights', '456', '--metrics', 'views'],
    arguments: { threadId: '456', metrics: ['views'] },
    result: insights,
    request: { method: 'get', url: '/456/insights', params: { metric: 'views' } },
  },
  {
    tool: 'threads_get_replies',
    cli: ['posts', 'replies', '456', '--reverse'],
    arguments: { threadId: '456', reverse: true },
    result: replies,
    request: { method: 'get', url: '/456/replies', params: { reverse: true } },
  },
  {
    tool: 'threads_get_conversation',
    cli: ['posts', 'conversation', '456', '--reverse=false'],
    arguments: { threadId: '456', reverse: false },
    result: conversation,
    request: { method: 'get', url: '/456/conversation', params: { reverse: false } },
  },
  {
    tool: 'threads_reply_to_thread',
    cli: [
      'posts',
      'reply',
      '456',
      '--text=--help',
      '--reply-control',
      'mentioned_only',
      '--expected-user-id',
      '123',
    ],
    arguments: {
      threadId: '456',
      text: '--help',
      replyControl: 'mentioned_only',
      expectedUserId: '123',
    },
    result: published,
    request: {
      method: 'post',
      url: '/123/threads',
      params: { reply_to_id: '456', text: '--help', reply_control: 'mentioned_only' },
    },
  },
];

it.each(examples)('matches CLI $cli to MCP $tool', async (example) => {
  const mcp = new Client({ name: 'parity-test', version: '1.0.0' });
  const server = new ThreadsMCPServer();
  server.setClient(await session.connect('mcp'));
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.run(serverTransport);
  try {
    await mcp.connect(clientTransport);
    requests.length = 0;
    const result = CallToolResultSchema.parse(
      await mcp.callTool({ name: example.tool, arguments: example.arguments })
    );
    const content = result.content[0];
    expect(content?.type).toBe('text');
    if (content?.type !== 'text') throw new Error('Expected JSON text from MCP');
    expect(JSON.parse(content.text)).toEqual(example.result);
    const mcpRequests = requests.splice(0);
    expect(mcpRequests[0]).toMatchObject(example.request);
    if (example.request.method === 'post') {
      expect(mcpRequests[1]).toMatchObject({
        method: 'post',
        url: '/123/threads_publish',
        params: { creation_id: 'media-container' },
      });
    }

    const cliOutput = await runCli([...example.cli, '--json'], session);
    expect(JSON.parse(cliOutput)).toEqual(example.result);
    expect(requests).toEqual(mcpRequests);
  } finally {
    await mcp.close();
  }
});

it('explains how to pass flag-like post text without publishing it by mistake', async () => {
  await expect(runCli(['posts', 'create', '--text', '--hello'], session)).rejects.toThrow(
    /--text=/
  );
  expect(requests).toEqual([]);
});

it.each([{ command: ['posts', 'create'] }, { command: ['posts', 'reply', '456'] }])(
  'refuses a write when the signed-in account differs from the approved account ($command)',
  async ({ command }) => {
    await expect(
      runCli([...command, '--text', 'Hello', '--expected-user-id', '999'], session)
    ).rejects.toThrow(/signed-in Threads account.*expected user ID/i);
    expect(requests).toEqual([]);
  }
);

it('rejects an invalid media URL before sending a publish request', async () => {
  await expect(runCli(['posts', 'create', '--image-url', 'not-a-url'], session)).rejects.toThrow(
    /imageUrl: Invalid url/
  );
  expect(requests).toEqual([]);
});

it.each(['', '  '])(
  'never publishes a top-level post for a blank reply target (%j)',
  async (target) => {
    await expect(
      runCli(['posts', 'create', '--text', 'Thanks!', '--reply-to-id', target], session)
    ).rejects.toThrow(/replyToId/);
    expect(requests).toEqual([]);
  }
);

it('prints the Meta authentication code and login hint without exposing the response body', async () => {
  vi.mocked(axios.create).mockImplementationOnce((config) =>
    createAxios({
      ...config,
      adapter: async (request) => {
        throw new AxiosError('Bad request', 'ERR_BAD_REQUEST', request, undefined, {
          config: request,
          status: 400,
          statusText: 'Bad Request',
          headers: {},
          data: { error: { code: 190, message: 'sensitive response payload' } },
        });
      },
    })
  );

  const message = await runCli(['profile', '--json'], session).catch(describeCliFailure);
  expect(message).toContain('HTTP 400, Meta code 190');
  expect(message).toContain('threads-mcp auth login');
  expect(message).not.toContain('sensitive response payload');
});
