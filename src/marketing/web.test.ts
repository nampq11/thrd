import { execFile as execFileCallback } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { expect, it, vi } from 'vitest';
import type { MarketingDraft } from '../types/marketing.js';
import { createMarketingApp } from './app.js';
import type { ScheduledPublisher } from './scheduler.js';
import { createMarketingServer } from './web.js';

const execFile = promisify(execFileCallback);
const entry = fileURLToPath(new URL('../index.ts', import.meta.url));
const tsx = createRequire(import.meta.url).resolve('tsx');
const launchArgs = ['--import', tsx, entry];

function value(html: string, name: string) {
  const match = new RegExp(`name="${name}" value="([^"]+)"`).exec(html);
  if (!match) throw new Error(`Missing form value ${name}`);
  return match[1];
}

it.each(['CLI', 'MCP'] as const)(
  'schedules exactly one of three drafts created by %s through the web',
  async (entryPoint) => {
    const directory = await mkdtemp(join(tmpdir(), 'thrd-marketing-e2e-'));
    const setupToken = 'test-setup-token-at-least-thirty-two-characters';
    const publicOrigin = 'http://127.0.0.1';
    let clock = new Date('2026-12-09T06:00:00Z');
    const published = vi.fn(async () => 'post-1');
    const publisher: ScheduledPublisher = {
      hasQuota: async () => true,
      createContainer: async () => 'container-1',
      getContainerStatus: async () => 'FINISHED',
      publish: published,
      getPublication: async (credentials, id) => ({
        threadsPostId: id,
        permalink: `https://www.threads.com/@${credentials.userId}/post/${id}`,
        publishedAt: clock.toISOString(),
      }),
      reconcile: async () => ({ status: 'unknown' }),
    };
    const app = createMarketingApp({
      directory,
      setupToken,
      publisher,
      now: () => clock,
      oauth: {
        authorizationUrl: (state) => `https://threads.example/authorize?state=${state}`,
        complete: async () => ({
          accessToken: 'test-meta-token',
          threadsUserId: 'an',
          username: 'an_pilot',
          expiresIn: 86_400,
        }),
      },
    });
    const server = createMarketingServer(app, publicOrigin);
    const mcp = new Client({ name: 'marketing-pilot', version: '1.0.0' });
    let transport: StdioClientTransport | undefined;
    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing test port');
      const origin = `${publicOrigin}:${address.port}`;
      let cookie = '';
      const web = (path: string, fields?: Record<string, string>, formOrigin = publicOrigin) =>
        fetch(`${origin}${path}`, {
          method: fields ? 'POST' : 'GET',
          redirect: 'manual',
          headers: {
            Cookie: cookie,
            ...(fields && {
              Origin: formOrigin,
              'Content-Type': 'application/x-www-form-urlencoded',
            }),
          },
          body: fields && new URLSearchParams(fields),
        });
      const setup = await web('/setup', {
        setupToken,
        name: 'Pilot',
        timeZone: 'Asia/Ho_Chi_Minh',
      });
      expect(setup.status).toBe(200);
      cookie = setup.headers.get('set-cookie')!.split(';')[0];
      const setupPage = await setup.text();
      const csrf = value(setupPage, 'csrf');
      const workspace = /href="(\/workspaces\/([\w-]+))"/.exec(setupPage)!;
      const [, base, workspaceId] = workspace;
      expect((await web(`${base}/connect`, { csrf }, 'https://another.example')).status).toBe(403);
      const connection = await web(`${base}/connect`, { csrf });
      const state = new URL(connection.headers.get('location')!).searchParams.get('state');
      expect((await web(`/oauth/threads/callback?state=${state}&code=test`)).status).toBe(303);
      const workspacePage = await (await web(base)).text();
      expect(workspacePage).toContain('@an_pilot');
      const accountId = /\/accounts\/([\w-]+)\/drafts/.exec(workspacePage)![1];
      const scope = { workspaceId, accountId };
      const draftsPath = `${base}/accounts/${accountId}/drafts`;
      const createAgent = async (name: string, permissions?: string[]) => {
        const form = new URLSearchParams({ csrf, name, accountId, intent: 'create' });
        for (const permission of permissions ?? ['draft.read', 'draft.create', 'draft.edit'])
          form.append('permission', permission);
        const { status, text } = await fetch(`${origin}${base}/assistant`, {
          method: 'POST',
          redirect: 'manual',
          headers: {
            Cookie: cookie,
            Origin: publicOrigin,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: form,
        }).then(async (response) => ({ status: response.status, text: await response.text() }));
        expect(status).toBe(200);
        return /<pre>(thrd_agent_[\w-]+)<\/pre>/.exec(text)![1];
      };
      const agentToken = await createAgent('Trợ lý thử');
      const workerToken = await createAgent('Worker thử', ['post.publish']);
      expect((await web(base, { csrf, name: 'Betterwithan' })).status).toBe(303);
      const env = { ...process.env, THRD_MARKETING_URL: origin, THRD_MARKETING_TOKEN: agentToken };
      const cli = async (operation: string, input: object) => {
        const { stdout } = await execFile(
          process.execPath,
          [...launchArgs, 'marketing', operation, '--input', JSON.stringify(input), '--json'],
          { env, timeout: 7000 }
        );
        return JSON.parse(stdout);
      };
      transport = new StdioClientTransport({
        command: process.execPath,
        args: [...launchArgs, 'marketing', 'mcp'],
        env,
        stderr: 'pipe',
      });
      await mcp.connect(transport, { timeout: 7000 });
      const call = async (name: string, args: object) => {
        const result = await mcp.callTool({ name: `marketing_${name}`, arguments: args });
        return result.structuredContent;
      };
      const status = await cli('workspace.status', scope);
      const campaignId = status.campaigns[0].campaignId;
      const input = (n: number) => ({
        ...scope,
        campaignId,
        idempotencyKey: `pilot-${n}`,
        content: { objective: `Bài ${n}`, text: `Mở đầu ${n}` },
      });
      const create = (n: number) =>
        entryPoint === 'CLI' ? cli('draft.create', input(n)) : call('draft_create', input(n));
      const first = await create(1);
      expect(await create(1)).toEqual(first);
      expect(await create(2)).toMatchObject({ ok: true });
      expect(await create(3)).toMatchObject({ ok: true });
      const { draftId } = first.draft as MarketingDraft;
      const draftPath = `${draftsPath}/${draftId}`;
      const preview = await (await web(draftPath)).text();
      expect(preview).toContain('Xem trước · Phiên bản 1');
      expect(
        (
          await cli('draft.approve', {
            ...scope,
            draftId,
            expectedRevision: 1,
            idempotencyKey: 'forbidden',
          })
        ).error.code
      ).toBe('FORBIDDEN');
      expect(
        (
          await web(draftPath, {
            csrf,
            intent: 'edit',
            expectedRevision: value(preview, 'expectedRevision'),
            idempotencyKey: 'edit-web',
            objective: 'Bài 1',
            text: 'Bản sửa trên web',
          })
        ).status
      ).toBe(303);
      expect(await call('draft_read', { ...scope, draftId })).toMatchObject({
        ok: true,
        draft: { revision: 2, content: { text: 'Bản sửa trên web' } },
      });
      expect(
        (
          await web(draftPath, {
            csrf,
            intent: 'approve',
            expectedRevision: '1',
            idempotencyKey: 'stale-approval',
          })
        ).status
      ).toBe(409);
      expect(
        (
          await web(draftPath, {
            csrf,
            intent: 'approve',
            expectedRevision: '2',
            idempotencyKey: 'approve-web',
          })
        ).status
      ).toBe(303);
      expect(
        (
          await web(draftPath, {
            csrf,
            intent: 'schedule',
            expectedRevision: '3',
            idempotencyKey: 'schedule-web',
            publishAt: '2026-12-09T20:00',
          })
        ).status
      ).toBe(303);
      const list = await cli('draft.list', scope);
      expect(list.drafts.map((draft: MarketingDraft) => draft.status).sort()).toEqual([
        'draft',
        'draft',
        'scheduled',
      ]);
      expect(list.drafts.find((draft: MarketingDraft) => draft.draftId === draftId)).toMatchObject({
        accountId,
        revision: 4,
        contentRevision: 2,
        approval: { contentRevision: 2 },
        schedule: { publishAt: '2026-12-09T13:00:00.000Z', timeZone: 'Asia/Ho_Chi_Minh' },
      });

      const assistant = await (await web(`${base}/assistant`)).text();
      expect(
        (
          await web(`${base}/assistant`, {
            csrf,
            agentId: value(assistant, 'agentId'),
            intent: 'revoke',
          })
        ).status
      ).toBe(303);
      expect(await call('draft_list', scope)).toMatchObject({
        ok: false,
        error: { code: 'UNAUTHENTICATED' },
      });

      clock = new Date('2026-12-09T13:00:00Z');
      const workerOptions = { directory, setupToken, workerToken, publisher, now: () => clock };
      const workers = [createMarketingApp(workerOptions), createMarketingApp(workerOptions)];
      expect((await Promise.all(workers.map((worker) => worker.runWorker()))).sort()).toEqual([
        0, 1,
      ]);
      expect(published).toHaveBeenCalledTimes(1);
      expect(await (await web(draftPath)).text()).toContain('Xem bài trên Threads (post-1)');
    } finally {
      await transport?.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(directory, { recursive: true, force: true });
    }
  },
  30_000
);
