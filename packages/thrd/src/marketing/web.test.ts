import { execFile as execFileCallback } from 'node:child_process';
import { randomUUID } from 'node:crypto';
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
const landingOrigin = 'https://betterwithan.com';
const appOrigin = 'https://app.betterwithan.com';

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
    const createContainer = vi.fn(async () => 'container-1');
    const createReplyContainer = vi.fn(async () => 'reply-container');
    const publisher: ScheduledPublisher = {
      hasQuota: async () => true,
      createContainer,
      createReplyContainer,
      getOwnedPublication: async (_credentials, reference, username) =>
        reference === '789' && username === 'an_pilot'
          ? {
              threadsPostId: '789',
              permalink: 'https://www.threads.com/@an_pilot/post/reviewed',
              publishedAt: clock.toISOString(),
            }
          : null,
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
      const web = (
        path: string,
        fields?: Record<string, string> | URLSearchParams,
        formOrigin = publicOrigin
      ) =>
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
      expect(connection.status).toBe(200);
      const authorizationLink = /href="([^"]+)" rel="noreferrer">Tiếp tục đến Threads<\/a>/.exec(
        await connection.text()
      );
      if (!authorizationLink) throw new Error('Missing Threads authorization link');
      const authorizationUrl = new URL(authorizationLink[1].replaceAll('&amp;', '&'));
      expect(authorizationUrl.origin).toBe('https://threads.example');
      const state = authorizationUrl.searchParams.get('state');
      expect(state).toBeTruthy();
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
        const response = await web(`${base}/assistant`, form);
        expect(response.status).toBe(200);
        const page = await response.text();
        const token = /<pre>(thrd_agent_[\w-]+)<\/pre>/.exec(page)![1];
        expect(page).toContain('~/.thrd/settings.json');
        expect(page).toContain('"token": "YOUR_ASSISTANT_TOKEN"');
        expect(page.split(token)).toHaveLength(2);
        return token;
      };
      const agentToken = await createAgent('Trợ lý thử');
      const workerToken = await createAgent('Worker thử', ['post.publish']);
      const assistantPage = await (await web(`${base}/assistant`)).text();
      expect(assistantPage).toContain('~/.thrd/settings.json');
      expect(assistantPage).toContain('"token": "YOUR_ASSISTANT_TOKEN"');
      expect(assistantPage).not.toContain(agentToken);
      expect(assistantPage).not.toContain(workerToken);
      expect((await web(base, { csrf, name: 'Betterwithan' })).status).toBe(303);
      const env = { ...process.env, THRD_MARKETING_URL: origin, THRD_MARKETING_TOKEN: agentToken };
      const cli = async (operation: string, input?: object) => {
        const args = [...launchArgs, 'marketing', operation, '--json'];
        if (input) args.push('--input', JSON.stringify(input));
        const { stdout } = await execFile(process.execPath, args, { env, timeout: 7000 });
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
      const status = await cli('workspace.status');
      expect(status).toMatchObject({ ok: true, account: { ...scope, username: 'an_pilot' } });
      expect(await call('workspace_status', {})).toEqual(status);
      const campaignId = status.campaigns[0].campaignId;
      const otherWorkspace = await app.accounts.setupWorkspace(setupToken, {
        name: 'Other pilot',
        timeZone: 'Asia/Ho_Chi_Minh',
      });
      const denied = { ok: false, error: { code: 'FORBIDDEN' } };
      const foreignScope = { ...scope, workspaceId: otherWorkspace.workspace.id };
      expect(await cli('draft.list', foreignScope)).toMatchObject(denied);
      expect(await call('draft_list', foreignScope)).toMatchObject(denied);
      expect(await call('draft_list', { accountId: 'another-account' })).toMatchObject(denied);
      const input = (n: number) => ({
        campaignId,
        idempotencyKey: `pilot-${n}`,
        content: { objective: `Bài ${n}`, text: `Mở đầu ${n}` },
      });
      const create = (n: number) =>
        entryPoint === 'CLI' ? cli('draft.create', input(n)) : call('draft_create', input(n));
      const first = await create(1);
      expect(await create(1)).toEqual(first);
      const second = await create(2);
      expect(second).toMatchObject({ ok: true });
      expect(await create(3)).toMatchObject({ ok: true });
      const { draftId } = first.draft as MarketingDraft;
      const draftPath = `${draftsPath}/${draftId}`;
      // Both adapters hand back the draft page built from the public origin.
      expect(first).toMatchObject({ ok: true, editUrl: `${publicOrigin}${draftPath}` });
      const attributionPath = `${base}/attribution`;
      const attribution = await web(attributionPath, { csrf, landingOrigin, appOrigin });
      expect(attribution.status).toBe(200);
      const ingestToken = /<pre>(tha_[\w-]+)<\/pre>/.exec(await attribution.text())?.[1];
      if (!ingestToken) throw new Error('Missing attribution token');
      const emit = (event: object) =>
        fetch(`${origin}/api/marketing/attribution/events`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${ingestToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(event),
        });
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
            text: `Bản sửa trên web ${landingOrigin}`,
            linkUrl: landingOrigin,
          })
        ).status
      ).toBe(303);
      const readDraft = (input: { workspaceId: string; accountId: string; draftId: string }) =>
        entryPoint === 'CLI' ? call('draft_read', input) : cli('draft.read', input);
      expect(await readDraft({ ...scope, draftId })).toMatchObject({
        ok: true,
        editUrl: `${publicOrigin}${draftPath}`,
        draft: { revision: 2, content: { text: `Bản sửa trên web ${landingOrigin}` } },
      });
      expect(
        (
          await web(draftPath, {
            csrf,
            intent: 'track',
            expectedRevision: '2',
            idempotencyKey: 'track-web',
          })
        ).status
      ).toBe(303);
      const { campaignCode, postCode } = first.draft as MarketingDraft;
      const tracked = `${landingOrigin}/?utm_source=threads&utm_medium=organic_social&utm_campaign=${campaignCode}&utm_content=${postCode}`;
      expect(await readDraft({ ...scope, draftId })).toMatchObject({
        draft: { revision: 3, content: { linkUrl: tracked, text: `Bản sửa trên web ${tracked}` } },
      });
      expect(await (await web(draftPath)).text()).toContain('Xem trước · Phiên bản 3');
      expect(
        (
          await web(draftPath, {
            csrf,
            intent: 'approve',
            expectedRevision: '2',
            idempotencyKey: 'stale-approval',
          })
        ).status
      ).toBe(409);
      expect(
        (
          await web(draftPath, {
            csrf,
            intent: 'approve',
            expectedRevision: '3',
            idempotencyKey: 'approve-web',
          })
        ).status
      ).toBe(303);
      expect(
        (
          await web(draftPath, {
            csrf,
            intent: 'schedule',
            expectedRevision: '4',
            idempotencyKey: 'schedule-web',
            publishAt: '2026-12-09T20:00',
          })
        ).status
      ).toBe(303);
      const list = await cli('draft.list', scope);
      expect(await call('draft_list', scope)).toEqual(list);
      expect(list.editUrls[draftId]).toBe(`${publicOrigin}${draftPath}`);
      expect(list.drafts.map((draft: MarketingDraft) => draft.status).sort()).toEqual([
        'draft',
        'draft',
        'scheduled',
      ]);
      expect(list.drafts.find((draft: MarketingDraft) => draft.draftId === draftId)).toMatchObject({
        accountId,
        revision: 5,
        contentRevision: 3,
        approval: { contentRevision: 3 },
        schedule: { publishAt: '2026-12-09T13:00:00.000Z', timeZone: 'Asia/Ho_Chi_Minh' },
      });

      if (entryPoint === 'CLI') {
        const reportPath = `${base}/accounts/${accountId}/report`;
        expect(await (await web(reportPath)).text()).toContain('Chưa kết nối đo lường');
        expect(await call('report_read', scope)).toMatchObject(denied);
        expect((await emit({ event: 'connection_check' })).status).toBe(200);

        const visit = { campaignCode, postCode, visitId: randomUUID() };
        for (const event of ['landing_arrival', 'open_app']) {
          expect(await (await emit({ ...visit, event })).json()).toEqual({
            ok: true,
            duplicate: false,
          });
        }
        const firstMessage = { ...visit, event: 'first_message_sent' };
        expect((await emit({ ...firstMessage, message: 'private test message' })).status).toBe(400);
        expect(await (await emit(firstMessage)).json()).toEqual({ ok: true, duplicate: false });
        expect(await (await emit(firstMessage)).json()).toEqual({ ok: true, duplicate: true });

        const permissions = new URLSearchParams({ csrf, intent: 'grants' });
        permissions.set('agentId', value(await (await web(`${base}/assistant`)).text(), 'agentId'));
        permissions.append('permission', 'draft.read');
        permissions.append('permission', 'report.read');
        const updatePermissions = await web(`${base}/assistant`, permissions);
        expect(updatePermissions.status).toBe(303);
        const reportInput = { ...scope, campaignId };
        const report = await cli('report.read', reportInput);
        expect(await call('report_read', reportInput)).toEqual(report);
        expect(report.report).toMatchObject({
          status: 'connected',
          publishing: { due: 0, onTime: 0, withinMinutes: 5 },
          posts: expect.arrayContaining([
            expect.objectContaining({
              draftId,
              campaignCode,
              postCode,
              arrivals: 1,
              openAppClicks: 1,
              firstMessages: 1,
              firstMessagesPer100Arrivals: 100,
              publication: {
                status: 'pending',
                scheduledAt: '2026-12-09T13:00:00.000Z',
                timeZone: 'Asia/Ho_Chi_Minh',
                publishedAt: null,
                onTime: null,
                reason: null,
              },
            }),
          ]),
        });
        expect(await (await web(reportPath)).text()).toContain(
          `>${postCode}</a></td><td>1</td><td>1</td><td>1</td><td>100</td>`
        );
      }

      const reply = {
        ...scope,
        idempotencyKey: 'reply-test',
        threadId: '12345',
        text: 'Cảm ơn bạn!',
      };
      if (entryPoint === 'MCP') {
        expect(await call('post_reply', reply)).toMatchObject({ error: { code: 'FORBIDDEN' } });
        expect(await cli('post.reply', reply)).toMatchObject({ error: { code: 'FORBIDDEN' } });
        expect(createReplyContainer).not.toHaveBeenCalled();
        const owner = await app.accounts.authenticate(cookie.split('=')[1]);
        if (!owner) throw new Error('Missing owner session');
        const actor = await app.accounts.authenticate(agentToken);
        if (!actor) throw new Error('Missing assistant token');
        await app.accounts.setAgentPermissions(owner, workspaceId, actor.actorId, [
          'draft.read',
          'post.reply',
        ]);
        expect(await call('post_reply', { ...reply, accountId: 'another-account' })).toMatchObject({
          error: { code: 'FORBIDDEN' },
        });
        expect(await call('post_reply', reply)).toMatchObject({
          ok: true,
          reply: { id: 'post-1' },
        });
        expect(await cli('post.reply', reply)).toMatchObject({ ok: true, reply: { id: 'post-1' } });
        expect(createReplyContainer).toHaveBeenCalledTimes(1);
        expect(createReplyContainer).toHaveBeenCalledWith(
          { userId: 'an', accessToken: 'test-meta-token' },
          '12345',
          'Cảm ơn bạn!'
        );
        expect(published).toHaveBeenCalledTimes(1);
        published.mockRejectedValueOnce(new Error('reply publish timed out'));
        const uncertain = { ...reply, idempotencyKey: 'reply-timeout' };
        expect(await call('post_reply', uncertain)).toMatchObject({
          error: { code: 'INVALID_STATE' },
        });
        expect(await cli('post.reply', uncertain)).toMatchObject({
          error: { code: 'INVALID_STATE' },
        });
        expect(published).toHaveBeenCalledTimes(2);
        published.mockClear();
      }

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
      expect(await call('draft_list', {})).toMatchObject({
        ok: false,
        error: { code: 'UNAUTHENTICATED' },
      });
      expect(await cli('draft.list', scope)).toMatchObject({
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
      expect(createContainer).toHaveBeenCalledWith(
        { userId: 'an', accessToken: 'test-meta-token' },
        expect.objectContaining({ linkUrl: tracked, text: `Bản sửa trên web ${tracked}` })
      );
      expect(await (await web(draftPath)).text()).toContain('Xem bài trên Threads (post-1)');
      if (entryPoint === 'MCP') {
        expect(await call('post_reply', reply)).toMatchObject({
          error: { code: 'UNAUTHENTICATED' },
        });
      }
      const secondPath = `${draftsPath}/${(second.draft as MarketingDraft).draftId}`;
      const reviewForm = (
        intent: string,
        expectedRevision: string,
        extra: Record<string, string> = {}
      ) =>
        web(secondPath, {
          csrf,
          intent,
          expectedRevision,
          idempotencyKey: `review-${intent}`,
          ...extra,
        });
      expect((await reviewForm('approve', '1')).status).toBe(303);
      expect((await reviewForm('schedule', '2', { publishAt: '2026-12-09T20:01' })).status).toBe(
        303
      );
      clock = new Date('2026-12-09T13:01:00Z');
      published.mockRejectedValueOnce(new Error('publish timed out'));
      expect(await workers[0].runWorker()).toBe(1);
      const review = await (await web(secondPath)).text();
      expect(review).toContain('Cần kiểm tra trên Threads');
      expect(review).not.toContain('Hủy lịch');
      if (entryPoint === 'CLI') {
        expect((await reviewForm('confirm-published', '3', { postId: '999' })).status).toBe(400);
        expect((await reviewForm('confirm-published', '3', { postId: '789' })).status).toBe(303);
        expect(await (await web(secondPath)).text()).toContain('Xem bài trên Threads (789)');
      } else {
        expect((await reviewForm('confirm-unpublished', '3')).status).toBe(400);
        expect(
          (await reviewForm('confirm-unpublished', '3', { checkedThreads: 'yes' })).status
        ).toBe(303);
        expect(await (await web(secondPath)).text()).toContain('Đã duyệt');
      }
      expect(await workers[0].runWorker()).toBe(0);
      expect(published).toHaveBeenCalledTimes(2);
    } finally {
      await transport?.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(directory, { recursive: true, force: true });
    }
  },
  30_000
);
