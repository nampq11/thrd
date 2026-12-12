import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fixture from '../../../../docs/fixtures/marketing-v1.json';
import { MarketingDraftSchema } from '../types/marketing.js';
import type { MarketingActor } from './accounts.js';
import { marketingLandingLink } from './attribution-link.js';
import { AttributionService } from './attribution.js';
import { draftSection } from './draft-store.js';
import { readMetaThreadMetrics, ThreadMetricsError } from './experiments-meta.js';
import { ExperimentReportInput, ExperimentService } from './experiments.js';
import { experimentPage } from './experiments-web.js';
import { ProfileService, reviewProfile } from './profiles.js';
import { MarketingStore } from './store.js';

const { workspace, campaign } = fixture;
const { workspaceId, accountId } = fixture.account;
const scope = { workspaceId, accountId };
const actor: MarketingActor = { actorId: 'owner', channel: 'web', sessionDigest: 'fixture' };
const baseDraft = MarketingDraftSchema.parse(fixture.scenarios.publish.steps[0].response.draft);
const destination = 'https://betterwithan.example/?lang=vi';
const origins = {
  landingOrigin: 'https://betterwithan.example',
  appOrigin: 'https://app.betterwithan.example',
};
const publishedAt = '2030-01-13T17:30:00.000Z';
const weekStart = '2030-01-14';

function draft(id: string) {
  const identity = { draftId: id, postCode: id };
  return {
    ...baseDraft,
    ...identity,
    content: {
      ...baseDraft.content,
      linkUrl: marketingLandingLink(new URL(destination), {
        ...identity,
        campaignCode: baseDraft.campaignCode,
      }),
    },
  };
}

function publish(id: string, input: { postId?: string; time?: string; link?: string } = {}) {
  const candidate = draft(id);
  const time = input.time ?? publishedAt;
  return MarketingDraftSchema.parse({
    ...candidate,
    status: 'published',
    content: { ...candidate.content, linkUrl: input.link ?? candidate.content.linkUrl },
    approval: {
      actorId: actor.actorId,
      contentRevision: 1,
      approvedAt: '2030-01-13T10:00:00.000Z',
    },
    schedule: { publishAt: time, timeZone: workspace.timeZone },
    publication: {
      publishedAt: time,
      threadsPostId: input.postId ?? '100',
      permalink: `https://threads.net/@betterwithan/post/${id}`,
    },
  });
}

describe('weekly writing experiments', () => {
  let store: MarketingStore;
  let directory: string;
  let attribution: AttributionService;
  let profiles: ProfileService;
  let service: ExperimentService;
  let profileId: string;
  let time: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'thrd-experiments-'));
    store = new MarketingStore(directory);
    time = '2030-01-13T16:00:00.000Z';
    const now = () => new Date(time);
    attribution = new AttributionService(store, now);
    profiles = new ProfileService(store, now);
    service = new ExperimentService(store, {
      profiles,
      attribution,
      now,
      readThreadMetrics: async (_actor, _scope, postId) => {
        if (postId === '100') return { views: 45, likes: 0 };
        throw new Error('Missing Threads insight permission');
      },
    });
    const profile = await profiles.confirm(workspaceId, actor.actorId, {
      confirmed: true,
      content: reviewProfile('https://betterwithan.com/'),
    });
    profileId = profile.profileId;
    await draftSection(store).transact((state) => {
      state.campaigns.push(campaign);
      state.drafts.push(draft('alpha'), draft('beta'), draft('mismatch'), draft('prior-week'));
    });
  });

  afterEach(async () => rm(directory, { recursive: true, force: true }));

  function settings() {
    return {
      name: 'Cách mở đầu',
      campaignId: campaign.campaignId,
      profileId,
      callToAction: baseDraft.content.callToAction!,
      destination,
      windowHours: 24,
      variantA: 'Câu hỏi',
      variantB: 'Tình huống',
    };
  }

  async function create() {
    const result = await service.create(scope, settings());
    if (!result.ok) throw new Error(result.error.message);
    return result.experiment.experimentId;
  }

  it('enforces scope and shared CTA/destination, and saves notes without revising confirmed profile content', async () => {
    const experimentId = await create();
    const assignment = { experimentId, draftId: 'alpha', variant: 'A' };
    await expect(
      service.create(scope, { ...settings(), destination: 'not a URL' })
    ).resolves.toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    await expect(
      service.create({ ...scope, workspaceId: 'other' }, settings())
    ).resolves.toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    await expect(
      service.assign({ ...scope, accountId: 'other' }, assignment)
    ).resolves.toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    await expect(service.assign(scope, assignment)).resolves.toMatchObject({ ok: true });
    await draftSection(store).transact((state) => {
      state.drafts[0].content.callToAction = 'Đăng ký ngay';
    });
    await expect(service.assign(scope, { ...assignment, variant: 'B' })).resolves.toMatchObject({
      ok: false,
      error: { code: 'INVALID_INPUT' },
    });
    await expect(
      service.saveNote(scope, { experimentId, weekStart, text: 'Thử câu hỏi ngắn.' })
    ).resolves.toEqual({ ok: true });
    await expect(
      service.saveNote(scope, { experimentId, weekStart, text: 'Thử câu hỏi cụ thể.' })
    ).resolves.toEqual({ ok: true });
    await expect(profiles.get(workspaceId, profileId, 1)).resolves.not.toHaveProperty(
      'writingNotes'
    );
    const profile = await profiles.get(workspaceId, profileId);
    expect(profile).toMatchObject({
      version: 1,
      writingNotes: [{ experimentId, weekStart, text: 'Thử câu hỏi cụ thể.' }],
    });
    await profiles.confirm(workspaceId, actor.actorId, {
      confirmed: true,
      profileId,
      expectedVersion: 1,
      content: profile!.content,
    });
    await expect(profiles.get(workspaceId, profileId)).resolves.toMatchObject({
      version: 2,
      writingNotes: [{ experimentId, weekStart, text: 'Thử câu hỏi cụ thể.' }],
    });
  });

  it('groups by local week and measures deduplicated conversion in each post window, preserving zero and missing states', async () => {
    const experimentId = await create();
    for (const [draftId, variant] of [
      ['alpha', 'A'],
      ['beta', 'B'],
      ['mismatch', 'A'],
      ['prior-week', 'B'],
    ]) {
      expect(await service.assign(scope, { experimentId, draftId, variant })).toEqual({ ok: true });
    }
    await draftSection(store).transact((state) => {
      state.drafts = [
        publish('alpha'),
        publish('beta', { postId: '101' }),
        publish('mismatch', { link: 'https://example.com' }),
        publish('prior-week', { time: '2030-01-13T16:59:59.000Z' }),
      ];
    });
    await expect(
      service.assign(scope, { experimentId, draftId: 'alpha', variant: 'B' })
    ).resolves.toMatchObject({ ok: false, error: { code: 'INVALID_STATE' } });
    const { ingestToken } = await attribution.configure(workspaceId, origins);
    await attribution.ingest(ingestToken, { event: 'connection_check' });
    const event = (type: string, visitId: string) =>
      attribution.ingest(ingestToken, {
        event: type,
        visitId,
        campaignCode: campaign.campaignCode,
        postCode: 'alpha',
      });
    const preview = randomUUID();
    await event('landing_arrival', preview);
    time = '2030-01-13T18:00:00.000Z';
    const converted = randomUUID();
    expect(await event('first_message_sent', converted)).toEqual({ duplicate: false, ok: true });
    await event('landing_arrival', converted);
    await event('first_message_sent', preview);
    const late = randomUUID();
    await event('landing_arrival', late);
    time = '2030-01-14T17:30:00.000Z';
    await event('first_message_sent', late);
    expect(await event('landing_arrival', preview)).toEqual({ duplicate: true, ok: true });
    await attribution.configure(workspaceId, origins);
    const report = await service.report({ ...scope, experimentId }, workspace.timeZone, actor);
    expect(report).toMatchObject({
      ok: true,
      report: {
        weekStart,
        weekEndExclusive: '2030-01-21',
        comparison: 'small_sample',
        posts: [
          {
            draftId: 'alpha',
            startsAt: publishedAt,
            endsAt: time,
            state: 'complete',
            attribution: { status: 'available', arrivals: 2, firstMessages: 1 },
            threads: { status: 'available', lifetime: { views: 45, likes: 0 }, observedAt: time },
          },
          {
            draftId: 'beta',
            attribution: { status: 'available', arrivals: 0, firstMessages: 0 },
            threads: { status: 'unavailable', reason: 'error' },
          },
          {
            draftId: 'mismatch',
            state: 'content_mismatch',
            attribution: { status: 'excluded' },
            threads: { status: 'unavailable', reason: 'excluded' },
          },
        ],
        groups: [
          { variant: 'A', posts: 1, excludedPosts: 1, firstMessagesPer100Arrivals: 50 },
          { variant: 'B', posts: 1, firstMessagesPer100Arrivals: null },
        ],
      },
    });
    if (!report.ok || !report.report) throw new Error('Expected weekly report');
    expect(report.report.posts).toHaveLength(3);
    const result = await experimentPage(service, {
      actor,
      workspace,
      accountId,
      base: '/fixture/account',
      csrf: '',
      query: new URLSearchParams({ experiment: experimentId, weekStart }),
      owner: false,
    });
    expect(result).toMatchObject({ body: expect.stringContaining('Lượt xem cộng dồn') });
    expect(result).toMatchObject({
      body: expect.stringContaining('Không đọc được chỉ số Threads'),
    });
    // A repeated render within the cache window neither calls Threads nor logs again.
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const reads: string[] = [];
    const cached = new ExperimentService(store, {
      profiles,
      attribution,
      now: () => new Date(time),
      readThreadMetrics: async (_actor, _scope, postId) => {
        reads.push(postId);
        return { views: 45 };
      },
    });
    try {
      await cached.report({ ...scope, experimentId }, workspace.timeZone, actor);
      await cached.report({ ...scope, experimentId }, workspace.timeZone, actor);
    } finally {
      log.mockRestore();
    }
    expect(reads).toEqual(['100', '101']);
    expect(log).not.toHaveBeenCalled();
    await expect(
      experimentPage(service, {
        actor,
        workspace,
        accountId,
        base: '/fixture/account',
        csrf: '',
        query: new URLSearchParams(),
        owner: false,
        form: new URLSearchParams({ intent: 'note', experimentId, weekStart, text: 'Ghi chú' }),
      })
    ).rejects.toMatchObject({ status: 403 });
  });

  it('does not count a connection with only partial coverage as zero', async () => {
    const experimentId = await create();
    expect(await service.assign(scope, { experimentId, draftId: 'alpha', variant: 'A' })).toEqual({
      ok: true,
    });
    await draftSection(store).transact((state) => {
      state.drafts[0] = publish('alpha');
    });
    time = '2030-01-14T18:00:00.000Z';
    const { ingestToken } = await attribution.configure(workspaceId, origins);
    await attribution.ingest(ingestToken, { event: 'connection_check' });
    await expect(
      service.report({ ...scope, experimentId, weekStart }, workspace.timeZone, actor)
    ).resolves.toMatchObject({
      report: {
        comparison: 'incomplete',
        posts: [{ attribution: { status: 'incomplete_coverage' } }],
        groups: [{ arrivals: null }, { arrivals: null }],
      },
    });
    expect(
      ExperimentReportInput.safeParse({
        ...scope,
        operation: 'experiment.report',
        weekStart: '2030-01-15',
      }).success
    ).toBe(false);
  });
});

it('reads only verified lifetime metrics from the fixed Threads Insights endpoint', async () => {
  const failed = await readMetaThreadMetrics(
    { userId: '8', accessToken: 'fixture' },
    '10',
    async () =>
      Response.json({ error: { code: 10, message: 'sensitive response payload' } }, { status: 400 })
  ).catch((error: unknown) => error);
  expect(failed).toBeInstanceOf(ThreadMetricsError);
  expect(failed).toMatchObject({ statusCode: 400, metaCode: 10 });
  expect(String(failed)).not.toContain('sensitive response payload');
  const values = await readMetaThreadMetrics(
    { userId: '8', accessToken: 'fixture' },
    '10',
    async (input, init) => {
      const url = new URL(input.toString());
      expect(url.origin + url.pathname).toBe('https://graph.threads.net/v1.0/10/insights');
      expect(url.searchParams.get('metric')).toContain('views');
      expect(url.searchParams.has('access_token')).toBe(false);
      expect(init?.headers).toEqual({ Authorization: 'Bearer fixture' });
      return new Response(
        JSON.stringify({
          data: [
            { name: 'views', period: 'lifetime', values: [{ value: 90 }] },
            { name: 'likes', period: 'lifetime', values: [{ value: 0 }] },
            { name: 'shares', period: 'day', values: [{ value: 200 }] },
            { name: 'quotes', period: 'lifetime', values: [{ value: -1 }] },
          ],
        })
      );
    }
  );
  expect(values).toEqual({ views: 90, likes: 0 });
});
