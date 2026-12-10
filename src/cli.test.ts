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
const postInsights = [{ name: 'views', period: 'lifetime', values: [{ value: 100 }] }];
const accountInsights = [
  {
    name: 'views',
    period: 'day',
    values: [
      { value: 100, end_time: '2026-01-02T00:00:00+0000' },
      { value: 120, end_time: '2026-01-03T00:00:00+0000' },
    ],
  },
  { name: 'likes', period: 'day', total_value: { value: 15 } },
  { name: 'replies', period: 'day', total_value: { value: 3 } },
  { name: 'reposts', period: 'day', total_value: { value: 2 } },
  { name: 'quotes', period: 'day', total_value: { value: 0 } },
  { name: 'followers_count', period: 'day', total_value: { value: 1000 } },
  {
    name: 'clicks',
    period: 'day',
    link_total_values: [
      { value: 5, link_url: 'https://example.com/' },
      { value: 2, link_url: 'https://example.com/about' },
    ],
  },
];
const accountMetrics = accountInsights.map(({ name }) => name);
const replies = { data: [{ id: '789', text: 'Thanks!' }] };
const conversation = { data: [{ id: '456' }, ...replies.data] };
const published = { id: 'published-post' };
const graphResponses = new Map<string, unknown>([
  ['/123', profile],
  ['/123/threads', { data: [post] }],
  ['/456', post],
  ['/456/insights', { data: postInsights }],
  ['/123/threads_insights', { data: accountInsights }],
  ['/456/replies', replies],
  ['/456/conversation', conversation],
  ['/123/threads_publish', published],
]);
const graphOverrides = new Map<string, (params: Record<string, unknown>) => unknown>();
const requests: Pick<AxiosRequestConfig, 'method' | 'url' | 'params'>[] = [];
const createAxios = axios.create.bind(axios);

beforeEach(() => {
  requests.length = 0;
  graphOverrides.clear();
  vi.spyOn(axios, 'create').mockImplementation((config) =>
    createAxios({
      ...config,
      adapter: async (request) => {
        const { method, url, params } = request;
        requests.push({ method, url, params });
        const override = graphOverrides.get(url ?? '');
        const data = override
          ? override(params)
          : method === 'post' && url === '/123/threads'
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
    cli: [
      'insights',
      '--metrics',
      accountMetrics.join(','),
      '--since',
      '1767225600',
      '--until',
      '1767398400',
    ],
    arguments: { metrics: accountMetrics, since: 1767225600, until: 1767398400 },
    result: accountInsights,
    request: {
      method: 'get',
      url: '/123/threads_insights',
      params: { metric: accountMetrics.join(','), since: 1767225600, until: 1767398400 },
    },
  },
  {
    tool: 'threads_get_insights',
    cli: ['insights', '456', '--metrics', 'views'],
    arguments: { threadId: '456', metrics: ['views'] },
    result: postInsights,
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

async function withMcp(test: (mcp: Client) => Promise<void>) {
  const mcp = new Client({ name: 'parity-test', version: '1.0.0' });
  const server = new ThreadsMCPServer();
  server.setClient(await session.connect('mcp'));
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.run(serverTransport);
  try {
    await mcp.connect(clientTransport);
    requests.length = 0;
    await test(mcp);
  } finally {
    await mcp.close();
  }
}

async function callToolJson(mcp: Client, name: string, args?: Record<string, unknown>) {
  const result = CallToolResultSchema.parse(await mcp.callTool({ name, arguments: args }));
  expect(result.isError).not.toBe(true);
  const content = result.content[0];
  if (content?.type !== 'text') throw new Error('Expected JSON text from MCP');
  return JSON.parse(content.text);
}

it.each(examples)('matches CLI $cli to MCP $tool', async (example) => {
  await withMcp(async (mcp) => {
    expect(await callToolJson(mcp, example.tool, example.arguments)).toEqual(example.result);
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
  });
});

it('reads an ID-only profile and selected profile and media fields through CLI and MCP', async () => {
  graphOverrides.set('/123', ({ fields }) => {
    if (fields === 'id') return { id: profile.id };
    if (fields === 'id,name,is_verified') {
      return { id: profile.id, name: 'Test User', is_verified: true, extra: 'unrequested' };
    }
    return profile;
  });
  const selectedPost = { id: post.id, permalink: post.permalink };
  graphOverrides.set('/456', () => selectedPost);
  graphOverrides.set('/123/threads', () => ({ data: [selectedPost] }));

  const cases = [
    { tool: 'threads_get_profile', cli: ['profile'], fields: ['id'], data: { id: profile.id } },
    {
      tool: 'threads_get_profile',
      cli: ['profile'],
      fields: ['id', 'name', 'is_verified'],
      data: { id: profile.id, name: 'Test User', is_verified: true },
    },
    {
      tool: 'threads_get_thread',
      cli: ['posts', 'get', post.id],
      fields: ['id', 'permalink'],
      args: { threadId: post.id },
      data: selectedPost,
    },
    {
      tool: 'threads_get_threads',
      cli: ['posts', 'list'],
      fields: ['id', 'permalink'],
      data: [selectedPost],
    },
  ];
  await withMcp(async (mcp) => {
    for (const { tool, cli, fields, args, data } of cases) {
      expect(await callToolJson(mcp, tool, { ...args, fields })).toEqual(data);
      expect(
        JSON.parse(await runCli([...cli, '--fields', fields.join(','), '--json'], session))
      ).toEqual(data);
    }
  });
});

it('rejects malformed known profile and media fields in selected responses', async () => {
  graphOverrides.set('/123', ({ fields }) =>
    fields === 'id,name' ? { id: profile.id, name: 42 } : profile
  );
  graphOverrides.set('/456', () => ({ id: post.id, permalink: true }));

  await withMcp(async (mcp) => {
    await expect(
      mcp.callTool({ name: 'threads_get_profile', arguments: { fields: ['id', 'name'] } })
    ).rejects.toThrow(/name.*Expected string/);
    await expect(runCli(['profile', '--fields', 'id,name'], session)).rejects.toThrow(/name/);
    await expect(
      mcp.callTool({
        name: 'threads_get_thread',
        arguments: { threadId: post.id, fields: ['id', 'permalink'] },
      })
    ).rejects.toThrow(/permalink.*Expected string/);
    await expect(
      runCli(['posts', 'get', post.id, '--fields', 'id,permalink'], session)
    ).rejects.toThrow(/permalink/);
  });
});

it.each(['cursors', 'next URL'])('paginates posts using %s', async (cursorSource) => {
  const cursor = 'next+/cursor=';
  graphOverrides.set('/123/threads', ({ after }) => {
    if (after === cursor) {
      return { data: [{ id: 'last-post' }], paging: { cursors: { after: 'last-cursor' } } };
    }
    return {
      data: [{ id: 'first-post' }],
      paging:
        cursorSource === 'cursors'
          ? {
              cursors: { after: cursor },
              next: 'https://graph.threads.net/v1.0/123/threads?access_token=test-token',
            }
          : {
              next: `https://graph.threads.net/v1.0/123/threads?access_token=test-token&after=${encodeURIComponent(cursor)}`,
            },
    };
  });

  const cli = ['posts', 'list', '--fields', 'id', '--limit', '1', '--json'];
  const args = { fields: ['id'], limit: 1 };
  await withMcp(async (mcp) => {
    expect(await callToolJson(mcp, 'threads_get_threads', args)).toEqual([{ id: 'first-post' }]);
    expect(JSON.parse(await runCli(cli, session))).toEqual([{ id: 'first-post' }]);

    const mcpFirst = await callToolJson(mcp, 'threads_get_threads', {
      ...args,
      includePagination: true,
    });
    const cliFirst = JSON.parse(await runCli([...cli, '--include-pagination'], session));
    expect(mcpFirst).toEqual({ data: [{ id: 'first-post' }], nextCursor: cursor });
    expect(cliFirst).toEqual(mcpFirst);

    const mcpSecond = await callToolJson(mcp, 'threads_get_threads', {
      ...args,
      includePagination: true,
      after: mcpFirst.nextCursor,
    });
    const cliSecond = JSON.parse(
      await runCli([...cli, '--include-pagination', '--after', cliFirst.nextCursor], session)
    );
    expect(mcpSecond).toEqual({ data: [{ id: 'last-post' }], nextCursor: null });
    expect(cliSecond).toEqual(mcpSecond);
    for (const request of requests.slice(-2)) {
      expect(request.params).toMatchObject({ fields: 'id', limit: 1, after: cursor });
    }
  });
});

it('returns a terminal envelope for an empty page and ignores paging metadata by default', async () => {
  await withMcp(async (mcp) => {
    graphOverrides.set('/123/threads', () => ({ data: [] }));
    const empty = { data: [], nextCursor: null };
    expect(await callToolJson(mcp, 'threads_get_threads', { includePagination: true })).toEqual(
      empty
    );
    expect(
      JSON.parse(await runCli(['posts', 'list', '--include-pagination', '--json'], session))
    ).toEqual(empty);

    graphOverrides.set('/123/threads', () => ({ data: [], paging: { cursors: { after: 7 } } }));
    expect(await callToolJson(mcp, 'threads_get_threads')).toEqual([]);
    expect(JSON.parse(await runCli(['posts', 'list', '--json'], session))).toEqual([]);
  });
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
  expect(message).toContain('thrd auth login');
  expect(message).not.toContain('sensitive response payload');
});
