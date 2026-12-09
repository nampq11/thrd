import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMarketingApp, type MarketingApp } from './app.js';
import type { MarketingActor } from './accounts.js';
import { accountPath } from './page.js';
import { PublishingError, type ThreadsPublisher } from './scheduler.js';
import { createMarketingServer } from './web.js';

const setupToken = 'on-time-report-setup-token-at-least-32-characters';
const timeZone = 'Asia/Ho_Chi_Minh';
const evening = '2026-12-09T13:00:00.000Z'; // 20:00 in the workspace time zone
const nextEvening = '2026-12-10T13:00:00.000Z';
const minute = 60_000;

function plus(iso: string, ms: number): string {
  return new Date(Date.parse(iso) + ms).toISOString();
}

describe('on-time publishing report', () => {
  let directory: string;
  let app: MarketingApp;
  let owner: MarketingActor;
  let reader: MarketingActor;
  let scope: { workspaceId: string; accountId: string };
  let session: string;
  let reportPath: string;
  let campaignId: string;
  let campaignCode: string;
  let clock: number;
  let publisher: ReturnType<typeof fakePublisher>;
  let nextPost: number;
  // The fake publisher keys each post by an ID bound to the draft objective when the draft is scheduled.
  const postByObjective = new Map<string, string>();
  const metaPublishedAt = new Map<string, string>();

  function fakePublisher() {
    const publication = (postId: string) => ({
      threadsPostId: postId,
      permalink: `https://www.threads.com/@an_pilot/post/${postId}`,
      publishedAt: metaPublishedAt.get(postId) ?? evening,
    });
    return {
      hasQuota: vi.fn(async () => true),
      createContainer: vi.fn<ThreadsPublisher['createContainer']>(async (_credentials, content) => {
        const postId = postByObjective.get(content.objective);
        if (!postId) throw new Error(`No post bound to draft "${content.objective}"`);
        return postId;
      }),
      getContainerStatus: vi.fn<ThreadsPublisher['getContainerStatus']>(async () => 'FINISHED'),
      publish: vi.fn<ThreadsPublisher['publish']>(async (_credentials, containerId) => containerId),
      getPublication: vi.fn<ThreadsPublisher['getPublication']>(async (_credentials, postId) =>
        publication(postId)
      ),
      getOwnedPublication: vi.fn<NonNullable<ThreadsPublisher['getOwnedPublication']>>(
        async (_credentials, postId) => (metaPublishedAt.has(postId) ? publication(postId) : null)
      ),
      reconcile: vi.fn<ThreadsPublisher['reconcile']>(async () => ({ status: 'unknown' })),
    } satisfies ThreadsPublisher;
  }

  async function mustAuthenticate(token: string): Promise<MarketingActor> {
    const actor = await app.accounts.authenticate(token);
    if (!actor) throw new Error('Test actor could not authenticate.');
    return actor;
  }

  // The workspace owner changes drafts through the same operation dispatch as CLI and MCP.
  async function mutate(request: object) {
    const result = await app.execute(owner, request);
    if (!result.ok || !('draft' in result)) throw new Error(JSON.stringify(result));
    return result.draft;
  }

  async function createDraft(objective: string, campaign = campaignId) {
    return mutate({
      ...scope,
      operation: 'draft.create',
      idempotencyKey: randomUUID(),
      campaignId: campaign,
      content: { objective, text: 'Nội dung thử' },
    });
  }

  async function schedule(
    objective: string,
    publishAt = evening,
    campaign = campaignId,
    metaDelayMs = 0
  ) {
    const postId = `post-${++nextPost}`;
    postByObjective.set(objective, postId);
    metaPublishedAt.set(postId, plus(publishAt, metaDelayMs));
    const idempotencyKey = randomUUID();
    const created = await createDraft(objective, campaign);
    const approved = await mutate({
      ...scope,
      operation: 'draft.approve',
      idempotencyKey,
      draftId: created.draftId,
      expectedRevision: created.revision,
    });
    return mutate({
      ...scope,
      operation: 'draft.schedule',
      idempotencyKey,
      draftId: created.draftId,
      expectedRevision: approved.revision,
      schedule: { publishAt, timeZone },
    });
  }

  async function readReport(campaignId?: string) {
    const result = await app.execute(reader, { operation: 'report.read', ...scope, campaignId });
    if (!result.ok || !('report' in result)) throw new Error(JSON.stringify(result));
    return result.report;
  }

  function publications() {
    return readReport().then((report) => report.posts.map((post) => post.publication));
  }

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'thrd-publication-report-'));
    clock = Date.parse('2026-12-09T06:00:00Z');
    nextPost = 0;
    postByObjective.clear();
    metaPublishedAt.clear();
    publisher = fakePublisher();
    const options = {
      directory,
      setupToken,
      publisher,
      now: () => new Date(clock),
      oauth: {
        authorizationUrl: (state: string) => `https://threads.example/?state=${state}`,
        complete: async () => ({
          accessToken: 'meta-token',
          threadsUserId: '100',
          username: 'an_pilot',
          expiresIn: 86_400,
        }),
      },
    };
    app = createMarketingApp(options);
    const { workspace, credential } = await app.accounts.setupWorkspace(setupToken, {
      name: 'Betterwithan (test)',
      timeZone,
    });
    session = await app.accounts.createWebSession(credential);
    owner = await mustAuthenticate(session);
    const authorize = new URL(await app.accounts.beginConnection(owner, workspace.id));
    const state = authorize.searchParams.get('state');
    if (!state) throw new Error('Missing connection state');
    scope = {
      workspaceId: workspace.id,
      accountId: (await app.accounts.completeConnection(owner, state, 'code')).accountId,
    };
    const worker = await app.accounts.createAgent(owner, workspace.id, scope.accountId, 'Worker', [
      'post.publish',
    ]);
    reader = await mustAuthenticate(
      (
        await app.accounts.createAgent(owner, workspace.id, scope.accountId, 'Reader', [
          'report.read',
        ])
      ).credential
    );
    const campaigns = await app.drafts.createCampaign(owner.actorId, {
      workspaceId: workspace.id,
      name: 'Ra mắt',
    });
    if (!campaigns.ok) throw new Error(campaigns.error.message);
    campaignId = campaigns.campaign.campaignId;
    campaignCode = campaigns.campaign.campaignCode;
    reportPath = `${accountPath(workspace.id, scope.accountId)}/report`;
    app = createMarketingApp({ ...options, workerToken: worker.credential });
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('reports a post published within five minutes of its schedule as on time', async () => {
    const draft = await schedule('Giới thiệu', evening, campaignId, 30_000);
    clock = Date.parse(evening);
    expect(await app.runWorker()).toBe(1);

    const report = await readReport();

    expect(report.publishing).toEqual({ due: 1, onTime: 1, withinMinutes: 5 });
    expect(report.posts).toEqual([
      expect.objectContaining({
        draftId: draft.draftId,
        campaignCode,
        postCode: draft.postCode,
        publication: {
          scheduledAt: evening,
          timeZone,
          status: 'published',
          publishedAt: plus(evening, 30_000),
          onTime: true,
          reason: null,
        },
      }),
    ]);
  });

  it('counts a post held back by quota as due but late and keeps the reason', async () => {
    await schedule('Giới thiệu', evening, campaignId, 15 * minute);
    publisher.hasQuota.mockResolvedValueOnce(false);
    clock = Date.parse(evening);
    expect(await app.runWorker()).toBe(1);
    expect(await readReport()).toMatchObject({
      publishing: { due: 1, onTime: 0, withinMinutes: 5 },
      posts: [
        {
          publication: {
            status: 'retrying',
            publishedAt: null,
            onTime: null,
            reason: 'quota_reached',
          },
        },
      ],
    });

    // Quota waits fifteen default retry intervals before the worker tries again.
    clock = Date.parse(plus(evening, 15 * minute));
    expect(await app.runWorker()).toBe(1);
    expect(await readReport()).toMatchObject({
      publishing: { due: 1, onTime: 0, withinMinutes: 5 },
      posts: [
        {
          publication: {
            status: 'published',
            publishedAt: plus(evening, 15 * minute),
            onTime: false,
            reason: 'quota_reached',
          },
        },
      ],
    });
  });

  it('accepts exactly five minutes, and any Meta timestamp before the schedule, as on time', async () => {
    await schedule('Đúng năm phút', evening, campaignId, 5 * minute);
    // Only clock skew can put Meta's time before the schedule; lateness is what the pilot measures.
    await schedule('Đồng hồ lệch', evening, campaignId, -6 * minute);
    clock = Date.parse(evening);
    expect(await app.runWorker()).toBe(2);

    const report = await readReport();

    expect(report.publishing).toEqual({ due: 2, onTime: 2, withinMinutes: 5 });
    expect(report.posts.map((post) => post.publication?.onTime)).toEqual([true, true]);
  });

  it('leaves out canceled, future and unscheduled posts and follows a reschedule', async () => {
    const canceled = await schedule('Đã hủy');
    await mutate({
      ...scope,
      operation: 'draft.cancelSchedule',
      idempotencyKey: randomUUID(),
      draftId: canceled.draftId,
      expectedRevision: canceled.revision,
    });
    const moved = await schedule('Đổi giờ');
    await mutate({
      ...scope,
      operation: 'draft.schedule',
      idempotencyKey: randomUUID(),
      draftId: moved.draftId,
      expectedRevision: moved.revision,
      schedule: { publishAt: nextEvening, timeZone },
    });
    const future = await schedule('Ngày mai', nextEvening);
    const unscheduled = await createDraft('Chưa hẹn');
    clock = Date.parse(evening);
    expect(await app.runWorker()).toBe(0);

    const report = await readReport();

    expect(report.publishing).toEqual({ due: 0, onTime: 0, withinMinutes: 5 });
    expect(report.posts.map((post) => [post.draftId, post.publication?.status ?? null])).toEqual([
      [canceled.draftId, 'canceled'],
      [moved.draftId, 'pending'],
      [future.draftId, 'pending'],
      [unscheduled.draftId, null],
    ]);
    expect(report.posts[1].publication).toMatchObject({
      scheduledAt: nextEvening,
      publishedAt: null,
      onTime: null,
    });
  });

  it('keeps failed and unresolved posts in the denominator and records a late manual confirmation', async () => {
    await schedule('Nội dung lỗi');
    const uncertain = await schedule('Mất phản hồi');
    publisher.createContainer.mockImplementationOnce(async () => {
      throw new PublishingError('invalid_content');
    });
    publisher.publish.mockRejectedValueOnce(new Error('publish timed out'));
    clock = Date.parse(evening);
    expect(await app.runWorker()).toBe(2);
    expect(await readReport()).toMatchObject({
      publishing: { due: 2, onTime: 0, withinMinutes: 5 },
      posts: [
        {
          publication: {
            status: 'failed',
            publishedAt: null,
            onTime: null,
            reason: 'invalid_content',
          },
        },
        {
          publication: {
            status: 'needs_review',
            publishedAt: null,
            onTime: null,
            reason: 'publish_outcome_unknown',
          },
        },
      ],
    });

    // The owner checks Threads and confirms that the second post went live forty minutes late.
    const postId = postByObjective.get('Mất phản hồi')!;
    metaPublishedAt.set(postId, plus(evening, 40 * minute));
    clock = Date.parse(plus(evening, 41 * minute));
    const confirmed = await app.resolvePublication(
      owner,
      { ...scope, draftId: uncertain.draftId, expectedRevision: uncertain.revision },
      { postId }
    );
    expect(confirmed).toMatchObject({ ok: true, draft: { status: 'published' } });
    expect(await publications()).toEqual([
      expect.objectContaining({ status: 'failed', reason: 'invalid_content' }),
      expect.objectContaining({
        status: 'published',
        publishedAt: plus(evening, 40 * minute),
        onTime: false,
        reason: 'manually_confirmed_publication',
      }),
    ]);
    expect((await readReport()).publishing).toEqual({ due: 2, onTime: 0, withinMinutes: 5 });
  });

  it('shows scheduled and actual times with an on-time summary on the report page', async () => {
    const server = createMarketingServer(app, 'http://127.0.0.1');
    const page = async () => {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing test port');
      const response = await fetch(`http://127.0.0.1:${address.port}${reportPath}`, {
        headers: { Cookie: `thrd_marketing=${session}` },
      });
      expect(response.status).toBe(200);
      return response.text();
    };
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      expect(await page()).toContain('Chưa có bài đến hạn để tính tỷ lệ đăng đúng giờ.');

      await schedule('Cần kiểm tra');
      await schedule('Trễ', evening, campaignId, 15 * minute);
      await schedule('Đúng giờ', evening, campaignId, 30_000);
      await createDraft('Chưa hẹn');
      publisher.publish.mockRejectedValueOnce(new Error('publish timed out'));
      // Jobs run in schedule order: the first loses its publish response, the second waits for quota.
      publisher.hasQuota.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      clock = Date.parse(evening);
      expect(await app.runWorker()).toBe(3);
      clock = Date.parse(plus(evening, 15 * minute));
      expect(await app.runWorker()).toBe(1);

      const html = await page();

      expect(html).toContain('Đăng đúng giờ: 1/3 bài đến hạn (trong vòng 5 phút sau giờ hẹn).');
      // 13:00 UTC is 20:00 in the workspace zone. Only the time of day is literal; Intl owns the date.
      const scheduled = /<td>20:00 [^<]*<\/td>/;
      expect(html).toMatch(
        new RegExp(
          `${scheduled.source}<td>Cần kiểm tra trên Threads · Chưa rõ kết quả đăng</td><td>—</td>`
        )
      );
      expect(html).toMatch(
        new RegExp(`${scheduled.source}<td>20:15 [^<]*<\/td><td>Trễ 15 phút</td>`)
      );
      expect(html).toMatch(new RegExp(`${scheduled.source}<td>20:00 [^<]*<\/td><td>Đúng giờ</td>`));
      expect(html).toContain('<td>—</td><td>—</td><td>—</td>');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('limits rows and the summary to the requested campaign', async () => {
    const other = await app.drafts.createCampaign(owner.actorId, {
      workspaceId: scope.workspaceId,
      name: 'Khác',
    });
    if (!other.ok) throw new Error(other.error.message);
    await schedule('Trong chiến dịch', evening, campaignId);
    await schedule('Cũng trong chiến dịch', evening, campaignId);
    await schedule('Chiến dịch khác', evening, other.campaign.campaignId);
    clock = Date.parse(evening);
    expect(await app.runWorker()).toBe(3);

    const every = await readReport();
    expect(every.publishing).toEqual({ due: 3, onTime: 3, withinMinutes: 5 });

    const filtered = await readReport(campaignId);

    expect(filtered.posts.map((post) => post.campaignCode)).toEqual([campaignCode, campaignCode]);
    expect(filtered.publishing).toEqual({ due: 2, onTime: 2, withinMinutes: 5 });
    expect(
      await app.execute(reader, { operation: 'report.read', ...scope, campaignId: 'missing' })
    ).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  });
});
