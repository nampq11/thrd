import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { draftSection } from './draft-store.js';
import { MetaThreadsPublisher } from './meta-publisher.js';
import {
  cancelDraftScheduleForEdit,
  PublishingError,
  resolveLocalPublishAt,
  SchedulerService,
  type ReconciliationResult,
  type SchedulerOptions,
  type ThreadsPublisher,
} from './scheduler.js';
import { MarketingStore } from './store.js';

const location = { workspaceId: 'workspace', accountId: 'account', draftId: 'draft' };
const publishAt = '2027-01-12T13:00:00.000Z';
const publication = {
  threadsPostId: '1234',
  permalink: 'https://www.threads.com/@example/post/example',
  publishedAt: publishAt,
};
const request = {
  ...location,
  operation: 'draft.schedule',
  expectedRevision: 2,
  idempotencyKey: 'schedule_1',
  schedule: { publishAt, timeZone: 'Asia/Ho_Chi_Minh' },
};

describe('local publication time', () => {
  it('resolves a Vietnamese evening and rejects invalid calendar or ambiguous times', () => {
    expect(resolveLocalPublishAt('2027-01-12T20:00', 'Asia/Ho_Chi_Minh')).toBe(publishAt);
    expect(() => resolveLocalPublishAt('2027-02-31T20:00', 'Asia/Ho_Chi_Minh')).toThrow();
    expect(() => resolveLocalPublishAt('2027-03-14T02:30', 'America/New_York')).toThrow();
    expect(() => resolveLocalPublishAt('2027-11-07T01:30', 'America/New_York')).toThrow();
  });
});

describe('publishing schedule and worker', () => {
  let directory: string;
  let store: MarketingStore;
  let scheduler: SchedulerService;
  let options: SchedulerOptions;
  let clock: number;
  let publisher: ReturnType<typeof fakePublisher>;

  function fakePublisher() {
    const publisher = {
      hasQuota: vi.fn(async () => true),
      createContainer: vi.fn(async () => '4567'),
      getContainerStatus: vi.fn<ThreadsPublisher['getContainerStatus']>(async () => 'FINISHED'),
      publish: vi.fn<ThreadsPublisher['publish']>(async () => publication.threadsPostId),
      getPublication: vi.fn(async () => publication),
      reconcile: vi.fn<ThreadsPublisher['reconcile']>(async () => ({ status: 'unknown' })),
    } satisfies ThreadsPublisher;
    return publisher;
  }

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'thrd-scheduler-'));
    store = new MarketingStore(directory);
    publisher = fakePublisher();
    clock = Date.parse('2027-01-12T12:00:00Z');
    options = {
      authorize: async (actor, workspaceId, accountId, permission) =>
        workspaceId === location.workspaceId &&
        accountId === location.accountId &&
        (permission === 'post.publish' ? actor === 'worker' : actor === 'marketer'),
      getPublishingCredentials: vi.fn(async () => ({ userId: '123', accessToken: 'private' })),
      publisher,
      now: () => new Date(clock),
      retryMs: 1_000,
    };
    scheduler = new SchedulerService(store, options);
    await draftSection(store).transact((state) => {
      state.drafts.push({
        ...location,
        campaignId: 'campaign',
        campaignCode: 'launch',
        postCode: 'intro',
        status: 'approved',
        revision: 2,
        contentRevision: 1,
        content: { objective: 'Giới thiệu', text: 'Chào bạn!' },
        approval: { actorId: 'marketer', contentRevision: 1, approvedAt: '2027-01-12T12:00:00Z' },
      });
    });
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  async function schedule() {
    expect(await scheduler.mutate('marketer', request)).toMatchObject({
      ok: true,
      draft: { status: 'scheduled', revision: 3, schedule: request.schedule },
    });
    clock = Date.parse(publishAt);
  }

  function history() {
    return scheduler.list('marketer', location);
  }

  it('reschedules and cancels atomically while keeping job history and idempotent retries', async () => {
    await schedule();
    const reschedule = {
      ...request,
      expectedRevision: 3,
      idempotencyKey: 'schedule_2',
      schedule: { ...request.schedule, publishAt: '2027-01-13T13:00:00Z' },
    };
    expect(await scheduler.mutate('marketer', reschedule)).toMatchObject({
      ok: true,
      draft: { revision: 4 },
    });
    const cancel = {
      ...location,
      operation: 'draft.cancelSchedule',
      expectedRevision: 4,
      idempotencyKey: 'cancel_2',
    };
    const canceled = await scheduler.mutate('marketer', cancel);
    expect(canceled).toMatchObject({ ok: true, draft: { status: 'approved', revision: 5 } });
    expect(await scheduler.mutate('marketer', cancel)).toEqual(canceled);
    expect(await scheduler.mutate('marketer', { ...cancel, expectedRevision: 5 })).toMatchObject({
      ok: false,
      error: { code: 'IDEMPOTENCY_CONFLICT' },
    });
    expect((await history()).map((job) => job.status)).toEqual(['canceled', 'canceled']);
    expect(await scheduler.runDue('worker')).toBe(0);
  });

  it('requires exact grants and publishes one approved revision across concurrent workers', async () => {
    expect(await scheduler.mutate('worker', request)).toMatchObject({
      ok: false,
      error: { code: 'FORBIDDEN' },
    });
    expect(
      await scheduler.mutate('marketer', { ...request, accountId: 'different' })
    ).toMatchObject({
      ok: false,
      error: { code: 'FORBIDDEN' },
    });
    await schedule();
    expect(await scheduler.runDue('marketer')).toBe(0);
    const secondWorker = new SchedulerService(new MarketingStore(directory), options);
    const processed = await Promise.all([
      scheduler.runDue('worker'),
      secondWorker.runDue('worker'),
    ]);
    expect(processed.sort()).toEqual([0, 1]);
    expect(publisher.publish).toHaveBeenCalledTimes(1);
    expect((await draftSection(store).read()).drafts[0]).toMatchObject({
      status: 'published',
      revision: 4,
      contentRevision: 1,
      publication,
    });
    expect((await history())[0].status).toBe('published');
  });

  it('reconciles a lost publish response and leaves an unresolved job locked for review', async () => {
    await schedule();
    publisher.publish.mockRejectedValueOnce(new Error('timeout'));
    await scheduler.runDue('worker');
    expect(publisher.reconcile).toHaveBeenCalledWith(expect.any(Object), '4567');
    expect((await history())[0]).toMatchObject({
      status: 'needs_review',
      history: expect.arrayContaining([
        expect.objectContaining({ reason: 'publish_outcome_unknown' }),
      ]),
    });
    expect(
      await draftSection(store).transact((state) =>
        cancelDraftScheduleForEdit(state, location.draftId)
      )
    ).toBe(false);
    expect(await new SchedulerService(store, options).runDue('worker')).toBe(0);
    expect(publisher.publish).toHaveBeenCalledTimes(1);
  });

  it.each([401, 429])(
    'requires review when HTTP %i does not prove Meta rejected the publish request',
    async (status) => {
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          Response.json({ data: [{ quota_usage: 1, config: { quota_total: 100 } }] })
        )
        .mockResolvedValueOnce(Response.json({ id: '4567' }))
        .mockResolvedValueOnce(Response.json({ status: 'FINISHED' }))
        .mockResolvedValueOnce(new Response('Upstream response unavailable', { status }))
        .mockResolvedValueOnce(Response.json({ status: 'FINISHED' }));
      options.publisher = new MetaThreadsPublisher(fetcher);
      options.invalidatePublishingCredentials = vi.fn(async () => {});

      await schedule();
      await scheduler.runDue('worker');

      expect(String(fetcher.mock.calls.at(-1)?.[0])).toBe(
        'https://graph.threads.net/v1.0/4567?fields=status'
      );
      expect((await history())[0]).toMatchObject({
        status: 'needs_review',
        dispatchStarted: true,
        history: expect.arrayContaining([
          expect.objectContaining({ reason: 'publish_outcome_unknown' }),
        ]),
      });
      expect(options.invalidatePublishingCredentials).not.toHaveBeenCalled();
      clock += 15_000;
      expect(await new SchedulerService(store, options).runDue('worker')).toBe(0);
      expect(
        fetcher.mock.calls.filter(([url]) => String(url).endsWith('/threads_publish'))
      ).toHaveLength(1);
    }
  );

  it.each([
    { reason: 'reconnect', status: 'reconnecting', delay: 1_000 },
    { reason: 'quota', status: 'retrying', delay: 15_000 },
  ] as const)(
    'retries a rejected publish after $reason without locking the draft',
    async ({ reason, status, delay }) => {
      await schedule();
      publisher.publish.mockRejectedValueOnce(new PublishingError(reason));
      await scheduler.runDue('worker');
      expect((await history())[0]).toMatchObject({ status, containerId: '4567' });
      expect((await history())[0].dispatchStarted).toBeUndefined();
      expect(publisher.reconcile).not.toHaveBeenCalled();
      clock += delay;
      await new SchedulerService(store, options).runDue('worker');
      expect((await history())[0].status).toBe('published');
      expect(publisher.createContainer).toHaveBeenCalledTimes(1);
      expect(publisher.publish).toHaveBeenCalledTimes(2);
    }
  );

  it.each(['published', 'unpublished'] as const)(
    'records a manual %s decision without sending another publish command',
    async (outcome) => {
      await schedule();
      publisher.publish.mockRejectedValueOnce(new Error('timeout'));
      await scheduler.runDue('worker');
      const decision =
        outcome === 'published' ? { publication } : { confirmedUnpublished: true as const };
      expect(
        await scheduler.resolveReview('worker', { ...location, expectedRevision: 3 }, decision)
      ).toMatchObject({ error: { code: 'FORBIDDEN' } });
      expect(
        await scheduler.resolveReview('marketer', { ...location, expectedRevision: 2 }, decision)
      ).toMatchObject({ error: { code: 'REVISION_CONFLICT' } });
      expect(
        await scheduler.resolveReview('marketer', { ...location, expectedRevision: 3 }, decision)
      ).toMatchObject({
        ok: true,
        draft: { revision: 4, status: outcome === 'published' ? 'published' : 'approved' },
      });
      expect((await history())[0].history.at(-1)).toMatchObject({
        reason: `manually_confirmed_${outcome === 'published' ? 'publication' : 'unpublished'}`,
        actorId: 'marketer',
      });
      expect(await scheduler.runDue('worker')).toBe(0);
      if (outcome === 'unpublished') {
        const retry = {
          ...request,
          expectedRevision: 4,
          idempotencyKey: 'manual-new-schedule',
          schedule: { ...request.schedule, publishAt: new Date(clock + 60000).toISOString() },
        };
        expect(await scheduler.mutate('marketer', retry)).toMatchObject({
          ok: true,
          draft: { status: 'scheduled', revision: 5 },
        });
        expect((await history())[0].status).toBe('canceled');
      }
      expect(publisher.publish).toHaveBeenCalledTimes(1);
    }
  );

  it('requires a post reference when Meta already confirmed publication', async () => {
    await schedule();
    publisher.publish.mockRejectedValueOnce(new Error('timeout'));
    publisher.reconcile.mockResolvedValueOnce({ status: 'published_unidentified' });
    await scheduler.runDue('worker');
    expect((await history())[0].history.at(-1)).toMatchObject({ reason: 'published_id_unknown' });
    expect(
      await scheduler.resolveReview(
        'marketer',
        { ...location, expectedRevision: 3 },
        { confirmedUnpublished: true }
      )
    ).toMatchObject({ error: { code: 'INVALID_STATE' } });
    expect(
      await scheduler.resolveReview(
        'marketer',
        { ...location, expectedRevision: 3 },
        { publication }
      )
    ).toMatchObject({ ok: true, draft: { status: 'published' } });
  });

  it('resumes metadata lookup with the saved ID after restart without republishing', async () => {
    await schedule();
    publisher.getPublication.mockRejectedValueOnce(new Error('timeout'));
    await scheduler.runDue('worker');
    expect((await history())[0]).toMatchObject({
      status: 'retrying',
      threadsPostId: publication.threadsPostId,
    });
    clock += 1_000;
    expect(await new SchedulerService(store, options).runDue('worker')).toBe(1);
    expect((await history())[0].status).toBe('published');
    expect(publisher.publish).toHaveBeenCalledTimes(1);
    expect(publisher.getPublication).toHaveBeenCalledTimes(2);
  });

  it('allows a fresh dispatch only when reconciliation proves the first container terminal', async () => {
    await schedule();
    publisher.publish.mockRejectedValueOnce(new Error('timeout'));
    publisher.reconcile.mockResolvedValueOnce({
      status: 'terminal_unpublished',
    } satisfies ReconciliationResult);
    await scheduler.runDue('worker');
    clock += 1_000;
    publisher.createContainer.mockResolvedValueOnce('7777');
    await scheduler.runDue('worker');
    expect(publisher.publish.mock.calls.map(([, containerId]) => containerId)).toEqual([
      '4567',
      '7777',
    ]);
    expect((await history())[0].status).toBe('published');
  });

  it('waits for publishing quota, container readiness, and reconnection without losing history', async () => {
    await schedule();
    options.invalidatePublishingCredentials = vi.fn(async () => {});
    publisher.hasQuota
      .mockRejectedValueOnce(new PublishingError('reconnect'))
      .mockResolvedValueOnce(false);
    publisher.getContainerStatus.mockResolvedValueOnce('IN_PROGRESS');
    await scheduler.runDue('worker');
    expect(options.invalidatePublishingCredentials).toHaveBeenCalledWith(
      'workspace',
      'account',
      'private'
    );
    expect((await history())[0].status).toBe('reconnecting');
    clock += 1_000;
    await scheduler.runDue('worker');
    expect(publisher.createContainer).not.toHaveBeenCalled();
    clock += 15_000;
    await scheduler.runDue('worker');
    expect(publisher.publish).not.toHaveBeenCalled();
    clock += 1_000;
    await scheduler.runDue('worker');
    expect(publisher.createContainer).toHaveBeenCalledTimes(1);
    expect(publisher.publish).toHaveBeenCalledTimes(1);
    expect((await history())[0].history.map((entry) => entry.reason)).toEqual(
      expect.arrayContaining(['credentials_unavailable', 'quota_reached', 'container_processing'])
    );
  });

  it('never dispatches a job canceled while its container is being prepared', async () => {
    await schedule();
    publisher.getContainerStatus.mockImplementationOnce(async () => {
      const canceled = await scheduler.mutate('marketer', {
        ...location,
        expectedRevision: 3,
        operation: 'draft.cancelSchedule',
        idempotencyKey: 'during_prepare',
      });
      expect(canceled.ok).toBe(true);
      return 'FINISHED';
    });
    await scheduler.runDue('worker');
    expect(publisher.publish).not.toHaveBeenCalled();
    expect((await history())[0].status).toBe('canceled');
  });

  it('reconciles an expired dispatch lease after a worker stops', async () => {
    await schedule();
    await draftSection(store).transact((state) => {
      const job = state.jobs[0];
      job.status = 'dispatching';
      job.dispatchStarted = true;
      job.containerId = '4567';
      job.lease = { id: 'former_worker', expiresAt: clock - 1 };
    });
    publisher.reconcile.mockResolvedValueOnce({ status: 'published', publication });
    await scheduler.runDue('worker');
    expect(publisher.publish).not.toHaveBeenCalled();
    expect((await history())[0].status).toBe('published');
  });
});
