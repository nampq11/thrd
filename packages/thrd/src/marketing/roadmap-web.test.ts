import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createMarketingApp } from './app.js';
import { MetaThreadsPublisher } from './meta-publisher.js';
import { csrfToken } from './http.js';
import { accountPath, draftPath, workspacePath } from './page.js';
import { reviewProfile } from './profiles.js';
import { createMarketingServer } from './web.js';

it('serves a public fixture dashboard and removes live tasks resolved through the agent API', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'thrd-today-'));
  const setupToken = 'today-test-setup-token-at-least-32-characters';
  const publicOrigin = 'http://127.0.0.1';
  const app = createMarketingApp({
    directory,
    setupToken,
    publisher: new MetaThreadsPublisher(async () => {
      throw new Error('The roadmap fixture does not publish to Threads');
    }),
    oauth: {
      authorizationUrl: (state) => `https://threads.example/?state=${state}`,
      complete: async () => ({
        accessToken: 'fake-access-token',
        threadsUserId: '100',
        username: 'betterwithan_test',
        expiresIn: 60_000,
      }),
    },
    inboxSource: {
      posts: async () => ({ items: ['200'] }),
      replies: async () => ({
        items: [
          {
            id: '300',
            username: 'hoanganh',
            text: 'Có thể xem thêm ở đâu?',
            timestamp: '2026-12-15T12:00:00Z',
          },
        ],
      }),
      mentions: async () => ({ items: [] }),
    },
  });
  const server = createMarketingServer(app, publicOrigin);
  try {
    const { workspace, credential } = await app.accounts.setupWorkspace(setupToken, {
      name: 'Betterwithan (test)',
      timeZone: 'Asia/Ho_Chi_Minh',
    });
    const session = await app.accounts.createWebSession(credential);
    const actor = await app.accounts.authenticate(session);
    if (!actor) throw new Error('Missing web actor');
    const authorize = await app.accounts.beginConnection(actor, workspace.id);
    const state = new URL(authorize).searchParams.get('state');
    if (!state) throw new Error('Missing connection state');
    const { accountId } = await app.accounts.completeConnection(actor, state, 'test-code');
    const agent = await app.accounts.createAgent(actor, workspace.id, accountId, 'Test reviewer', [
      'draft.read',
      'draft.create',
      'draft.approve',
      'post.reply',
    ]);
    const campaigns = await app.drafts.createCampaign(actor.actorId, {
      workspaceId: workspace.id,
      name: 'Ra mắt',
    });
    if (!campaigns.ok) throw new Error(campaigns.error.message);
    const profile = await app.profiles.confirm(workspace.id, actor.actorId, {
      confirmed: true,
      content: reviewProfile('https://betterwithan.com'),
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test port');
    const origin = `${publicOrigin}:${address.port}`;
    const base = `/workspaces/${workspace.id}`;
    const account = `${base}/accounts/${accountId}`;
    const auth = { Cookie: `thrd_marketing=${session}` };
    const web = (path: string, fields?: Record<string, string>) =>
      fetch(`${origin}${path}`, {
        headers: { ...auth, ...(fields && { Origin: publicOrigin }) },
        method: fields ? 'POST' : 'GET',
        body: fields && new URLSearchParams({ csrf: csrfToken(session), ...fields }),
        redirect: 'manual',
      });
    const operate = (input: object, credential = agent.credential) =>
      fetch(`${origin}/api/marketing/operations`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${credential}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ workspaceId: workspace.id, accountId, ...input }),
      });
    const operation = async (input: object) => {
      const response = await operate(input);
      const result = await response.json();
      expect(result).toMatchObject({ ok: true });
      return result;
    };

    expect(await (await fetch(`${origin}/demo/today`)).text()).toContain('Dữ liệu mẫu');
    const notSignedIn = await fetch(`${origin}${base}/today`, { redirect: 'manual' });
    expect(notSignedIn.status).toBe(303);
    expect(notSignedIn.headers.get('location')).toBe('/');

    await operation({ operation: 'inbox.sync' });
    const created = await operation({
      operation: 'draft.create',
      campaignId: campaigns.campaign.campaignId,
      idempotencyKey: 'today-draft',
      content: { objective: 'Cần duyệt qua trợ lý', text: 'Nội dung thử' },
    });
    const { draft } = created;
    const editUrl = `${publicOrigin}${account}/drafts/${draft.draftId}`;
    expect(created.editUrl).toBe(editUrl);
    const dashboard = await (await web(`${base}/today`)).text();
    // The link carries the public origin, so request its path on the test port.
    const linked = await fetch(`${origin}${new URL(editUrl).pathname}`, { headers: auth });
    expect(await linked.text()).toContain('Xem trước · Phiên bản 1');
    expect(dashboard).toContain(`${account}/drafts/${draft.draftId}`);
    expect(dashboard).toContain(`${account}/inbox/300`);
    // The fake connection lasts 60_000 seconds, so Today flags it as expiring within seven days.
    expect(dashboard).toContain(
      `<li><a href="${base}">@betterwithan_test</a> <span class="muted">· Hết hạn `
    );
    expect((await web(`${account}/inbox/300`)).status).toBe(200);
    expect(await operation({ operation: 'draft.read', draftId: draft.draftId })).toMatchObject({
      editUrl,
    });
    expect(await operation({ operation: 'draft.list' })).toMatchObject({
      editUrls: { [draft.draftId]: editUrl },
    });
    const missing = await operate({ operation: 'draft.read', draftId: 'draft_missing' });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({
      ok: false,
      error: { code: 'NOT_FOUND', message: 'Draft not found.' },
    });

    expect(
      await operation({
        operation: 'draft.approve',
        draftId: draft.draftId,
        expectedRevision: draft.revision,
        idempotencyKey: 'today-approve',
      })
    ).toMatchObject({ editUrl });
    await operation({
      operation: 'inbox.update',
      itemId: '300',
      expectedRevision: 1,
      category: 'question',
      status: 'resolved',
      assigneeId: null,
    });
    const refreshed = await (await web(`${base}/today`)).text();
    expect(refreshed).toContain('Không có bản nháp cần duyệt.');
    expect(refreshed).toContain('Không có phản hồi cần xử lý.');
    const experimentPath = `${account}/experiments`;
    expect((await web(experimentPath)).status).toBe(200);
    const report = await operate({ operation: 'experiment.report' });
    expect(report.status).toBe(403);
    expect(await report.json()).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });

    const creation = await web(experimentPath, {
      intent: 'create',
      name: 'Hai cách mở đầu',
      campaignId: campaigns.campaign.campaignId,
      profileId: profile.profileId,
      callToAction: 'Trò chuyện với An',
      destination: 'https://betterwithan.com',
      windowHours: '168',
      variantA: 'Câu hỏi',
      variantB: 'Câu chuyện',
    });
    expect(creation.status).toBe(303);
    const details = new URL(creation.headers.get('location')!, origin);
    const experimentId = details.searchParams.get('experiment')!;
    const result = await web(`${details.pathname}${details.search}`);
    expect(await result.text()).toContain('Mẫu còn nhỏ');
    const reader = await app.accounts.createAgent(actor, workspace.id, accountId, 'Report reader', [
      'report.read',
    ]);
    const permitted = await operate(
      { operation: 'experiment.report', experimentId, weekStart: '2026-12-14' },
      reader.credential
    );
    expect(permitted.status).toBe(200);
    expect(await permitted.json()).toMatchObject({
      ok: true,
      report: { experiment: { experimentId }, weekStart: '2026-12-14', comparison: 'small_sample' },
    });
    expect(
      (
        await web(experimentPath, {
          intent: 'note',
          experimentId,
          weekStart: '2026-12-14',
          text: 'Dùng câu hỏi <ngắn>',
        })
      ).status
    ).toBe(303);
    expect(await (await web(`${base}/profiles?profile=${profile.profileId}`)).text()).toContain(
      'Dùng câu hỏi &lt;ngắn&gt;'
    );
  } finally {
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

it('shows affected drafts from every connected account after a profile update', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'thrd-profile-web-'));
  const setupToken = 'profile-test-setup-token-at-least-32-characters';
  const publicOrigin = 'http://127.0.0.1';
  const app = createMarketingApp({
    directory,
    setupToken,
    publisher: new MetaThreadsPublisher(async () => {
      throw new Error('The profile fixture does not publish to Threads');
    }),
    oauth: {
      authorizationUrl: (state) => `https://threads.example/?state=${state}`,
      complete: async (code) => ({
        accessToken: 'fake-access-token',
        threadsUserId: code,
        username: `test_${code}`,
        expiresIn: 60_000,
      }),
    },
  });
  const server = createMarketingServer(app, publicOrigin);
  try {
    const { workspace, credential } = await app.accounts.setupWorkspace(setupToken, {
      name: 'Profile fixture',
      timeZone: 'Asia/Ho_Chi_Minh',
    });
    const workspaceId = workspace.id;
    const session = await app.accounts.createWebSession(credential);
    const actor = await app.accounts.authenticate(session);
    if (!actor) throw new Error('Missing web actor');
    const connect = async (code: string) => {
      const authorize = await app.accounts.beginConnection(actor, workspaceId);
      const state = new URL(authorize).searchParams.get('state');
      if (!state) throw new Error('Missing connection state');
      return (await app.accounts.completeConnection(actor, state, code)).accountId;
    };
    const first = await connect('100');
    const second = await connect('200');
    const campaign = await app.drafts.createCampaign(actor.actorId, {
      workspaceId,
      name: 'Ra mắt',
    });
    if (!campaign.ok) throw new Error(campaign.error.message);
    const content = reviewProfile('https://betterwithan.com');
    const profile = await app.profiles.confirm(workspaceId, actor.actorId, {
      confirmed: true,
      content,
    });
    const unrelated = await app.profiles.confirm(workspaceId, actor.actorId, {
      confirmed: true,
      content: { ...content, name: 'Sản phẩm khác' },
    });
    const create = async (
      accountId: string,
      objective: string,
      profileId: string,
      profileVersion: number
    ) => {
      const result = await app.drafts.mutate(actor.actorId, {
        operation: 'draft.create',
        workspaceId,
        accountId,
        campaignId: campaign.campaign.campaignId,
        idempotencyKey: randomUUID(),
        content: { objective, text: 'Nội dung thử' },
        profile: { profileId, profileVersion },
      });
      if (!result.ok) throw new Error(result.error.message);
      return draftPath(accountPath(workspaceId, accountId), result.draft.draftId);
    };
    const staleFirst = await create(first, 'Xem lại <CTA>', profile.profileId, 1);
    const staleSecond = await create(second, 'Xem lại ưu đãi', profile.profileId, 1);
    const other = await create(second, 'Nháp sản phẩm khác', unrelated.profileId, 1);

    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test port');
    const origin = `${publicOrigin}:${address.port}`;
    const path = `${workspacePath(workspaceId)}/profiles`;
    const profilePath = `${path}?profile=${profile.profileId}`;
    const headers = { Cookie: `thrd_marketing=${session}` };
    const getProfile = () =>
      fetch(`${origin}${profilePath}`, { headers }).then((response) => response.text());
    expect(await getProfile()).not.toContain(staleFirst);
    const { name, description, audience, voice, sourceUrl } = content;
    const update = await fetch(`${origin}${path}`, {
      method: 'POST',
      redirect: 'manual',
      headers: { ...headers, Origin: publicOrigin },
      body: new URLSearchParams({
        csrf: csrfToken(session),
        profileId: profile.profileId,
        expectedVersion: '1',
        confirmed: 'yes',
        name,
        description,
        audience,
        voice,
        sourceUrl: sourceUrl ?? '',
        callToAction: 'Mở cuộc trò chuyện với An',
      }),
    });
    expect(update.status).toBe(303);
    expect(update.headers.get('location')).toBe(profilePath);
    const current = await create(first, 'Nháp phiên bản mới', profile.profileId, 2);
    const view = await getProfile();
    expect(view).toContain('Bài viết dùng phiên bản hồ sơ cũ');
    expect(view).toContain(`href="${staleFirst}">Xem lại &lt;CTA&gt;</a> · @test_100`);
    expect(view).toContain(`href="${staleSecond}">Xem lại ưu đãi</a> · @test_200`);
    expect(view).not.toContain(other);
    expect(view).not.toContain(current);
  } finally {
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});
