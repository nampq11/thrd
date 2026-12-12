import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MarketingDraftSchema } from '../types/marketing.js';
import { draftSection } from './draft-store.js';
import { parseDraftForm, renderDraftForm, renderDraftPreview } from './draft-view.js';
import { DraftService } from './drafts.js';
import { reviewProfile } from './profiles.js';
import { MarketingStore } from './store.js';

const scope = { workspaceId: 'workspace', accountId: 'account' };
const content = { objective: 'Mời trò chuyện', text: 'Hôm nay bạn muốn nói về điều gì?' };
const profile = { profileId: 'product', profileVersion: 1 };
const savedProfile = {
  workspaceId: scope.workspaceId,
  profileId: profile.profileId,
  version: 1,
  content: reviewProfile('https://betterwithan.com'),
  confirmedAt: '2027-01-11T08:00:00.000Z',
  confirmedBy: 'owner',
};

describe('marketing drafts', () => {
  let directory: string;
  let store: MarketingStore;
  let service: DraftService;
  let agentActive: boolean;
  let campaignId: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'thrd-drafts-'));
    store = new MarketingStore(directory);
    agentActive = true;
    service = new DraftService(store, {
      authorizeWorkspace: (actor, workspace) =>
        workspace === scope.workspaceId && (actor === 'owner' || agentActive),
      authorizeCampaignCreation: (actor, workspace) =>
        actor === 'owner' && workspace === scope.workspaceId,
      authorizeAccount: (actor, workspace, account, permission) =>
        workspace === scope.workspaceId &&
        account === scope.accountId &&
        (actor === 'owner' ||
          (actor === 'agent' &&
            agentActive &&
            ['draft.read', 'draft.create', 'draft.edit'].includes(permission))),
      findProfile: (workspace, ref) =>
        workspace === scope.workspaceId &&
        ref.profileId === profile.profileId &&
        ref.profileVersion === profile.profileVersion
          ? savedProfile
          : undefined,
      now: () => new Date('2027-01-11T08:00:00.000Z'),
    });
    const created = await service.createCampaign('owner', {
      workspaceId: scope.workspaceId,
      name: 'Ra mắt Betterwithan',
    });
    if (!created.ok) throw new Error(created.error.message);
    campaignId = created.campaign.campaignId;
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  const createRequest = (campaignId: string, idempotencyKey: string) => ({
    ...scope,
    campaignId,
    content,
    operation: 'draft.create',
    idempotencyKey,
  });

  it('persists three drafts, binds approval to the preview and rejects stale edits', async () => {
    const results = await Promise.all(
      ['one', 'two', 'three'].map((key) => service.mutate('agent', createRequest(campaignId, key)))
    );
    expect(results.every((result) => result.ok)).toBe(true);
    const initial = results[0];
    if (!initial.ok) throw new Error(initial.error.message);
    const location = { ...scope, draftId: initial.draft.draftId };
    expect(renderDraftPreview(initial.draft, 'studio_may')).toContain(content.text);

    const approval = {
      ...location,
      expectedRevision: 1,
      operation: 'draft.approve',
      idempotencyKey: 'approve',
    };
    expect(await service.mutate('agent', approval)).toMatchObject({
      ok: false,
      error: { code: 'FORBIDDEN' },
    });
    expect(await service.mutate('owner', approval)).toMatchObject({
      ok: true,
      draft: {
        status: 'approved',
        revision: 2,
        approval: { actorId: 'owner', contentRevision: 1 },
      },
    });

    const edits = await Promise.all(
      ['A', 'B'].map((text) =>
        service.mutate('agent', {
          ...location,
          operation: 'draft.edit',
          expectedRevision: 2,
          idempotencyKey: `edit_${text}`,
          content: { ...content, text },
        })
      )
    );
    expect(edits.filter((result) => result.ok)).toHaveLength(1);
    expect(edits).toContainEqual({
      ok: false,
      error: {
        code: 'REVISION_CONFLICT',
        message: 'The draft changed since it was loaded.',
        expectedRevision: 2,
        currentRevision: 3,
      },
    });
    expect(await service.get('owner', location)).toMatchObject({
      ok: true,
      draft: { status: 'draft', revision: 3, contentRevision: 2, approval: null },
    });
    expect((await draftSection(new MarketingStore(directory)).read()).drafts).toHaveLength(3);
  });

  it('replays an identical create before checking revisions but honors revocation and account scope', async () => {
    const request = { ...createRequest(campaignId, 'retry'), profile };
    const creates = await Promise.all([
      service.mutate('agent', request),
      service.mutate('agent', request),
    ]);
    const first = creates[0];
    if (!first.ok) throw new Error(first.error.message);
    expect(creates[1]).toEqual(first);
    expect(first.draft.profile).toEqual(profile);
    const location = { ...scope, draftId: first.draft.draftId };
    await service.mutate('owner', {
      ...location,
      expectedRevision: 1,
      operation: 'draft.approve',
      idempotencyKey: 'approve',
    });
    expect(await service.mutate('agent', request)).toEqual(first);
    expect(
      await service.mutate('agent', { ...request, content: { ...content, text: 'Nội dung khác' } })
    ).toMatchObject({ ok: false, error: { code: 'IDEMPOTENCY_CONFLICT' } });
    expect(
      await service.get('owner', { ...location, workspaceId: 'anotherWorkspace' })
    ).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(await service.get('owner', { ...location, accountId: 'anotherAccount' })).toMatchObject({
      ok: false,
      error: { code: 'FORBIDDEN' },
    });
    expect(
      await service.mutate('owner', { ...request, profile: { ...profile, profileVersion: 4 } })
    ).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    agentActive = false;
    expect(await service.mutate('agent', request)).toMatchObject({
      ok: false,
      error: { code: 'FORBIDDEN' },
    });
    expect((await draftSection(store).read()).drafts).toHaveLength(1);
  });

  it('drops schedule and approval together when an approved snapshot is edited', async () => {
    const initial = await service.mutate('agent', createRequest(campaignId, 'one'));
    if (!initial.ok) throw new Error(initial.error.message);
    const location = { ...scope, draftId: initial.draft.draftId };
    const schedule = { publishAt: '2027-01-12T13:00:00Z', timeZone: 'Asia/Ho_Chi_Minh' };
    await draftSection(store).transact((state) => {
      state.drafts[0] = {
        ...initial.draft,
        status: 'scheduled',
        revision: 3,
        approval: { actorId: 'owner', contentRevision: 1, approvedAt: '2027-01-11T08:00:00Z' },
        schedule,
      };
      state.jobs.push({
        ...location,
        ...schedule,
        jobId: 'job',
        draftRevision: 3,
        status: 'dispatching',
        dispatchStarted: true,
        failures: 0,
        nextAttemptAt: schedule.publishAt,
        history: [],
      });
    });
    const request = {
      ...location,
      content,
      expectedRevision: 3,
      operation: 'draft.edit',
      idempotencyKey: 'edit',
    };
    expect(await service.mutate('agent', request)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_STATE' },
    });
    await draftSection(store).transact((state) => {
      state.jobs[0].status = 'pending';
      state.jobs[0].dispatchStarted = false;
    });
    const result = await service.mutate('agent', request);
    if (!result.ok) throw new Error(result.error.message);
    expect(MarketingDraftSchema.parse(result.draft)).toMatchObject({
      status: 'draft',
      approval: null,
      revision: 4,
      contentRevision: 2,
    });
    expect(result.draft).not.toHaveProperty('schedule');
    expect(result.draft.postCode).toBe(initial.draft.postCode);
    expect((await draftSection(store).read()).jobs[0]).toMatchObject({
      status: 'canceled',
      history: [{ status: 'canceled', at: '2027-01-11T08:00:00.000Z' }],
    });
  });

  it('renders the profile version and escapes user draft content in both editor and preview', async () => {
    const form = new URLSearchParams({
      objective: 'Mời trò chuyện',
      text: '</textarea><script>',
      profile: 'product:1',
      mediaType: 'image',
      mediaUrl: 'https://example.test/image.png',
      linkUrl: 'https://example.test/landing',
      callToAction: 'Trò chuyện với An',
    });
    const initial = await service.mutate('agent', {
      ...createRequest(campaignId, 'preview'),
      ...parseDraftForm(form),
    });
    if (!initial.ok) throw new Error(initial.error.message);
    const html = renderDraftForm({
      action: '/drafts/123',
      csrf: 'csrf',
      campaigns: [],
      profiles: [],
      draft: initial.draft,
    });
    const preview = renderDraftPreview(initial.draft, 'studio&may');
    expect(html).toContain('Giữ phiên bản 1');
    expect(html).toContain('name="expectedRevision" value="1"');
    expect(html).toContain('&lt;/textarea&gt;&lt;script&gt;');
    expect(preview).toContain('&lt;/textarea&gt;&lt;script&gt;');
    expect(preview).toContain('@studio&amp;may');
    expect(preview).toContain('Trò chuyện với An\n\nhttps://example.test/landing');
    expect(preview).toContain('Xem ảnh đính kèm');
    expect(
      await service.mutate('agent', {
        ...createRequest(campaignId, 'badLink'),
        content: { ...content, linkUrl: 'javascript:alert(1)' },
      })
    ).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
  });
});
