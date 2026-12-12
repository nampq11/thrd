import { describe, expect, it } from 'vitest';
import fixture from '../../../../../docs/fixtures/marketing-v1.json';
import {
  MarketingAccountSchema,
  MarketingCampaignSchema,
  MarketingDraftSchema,
  MarketingGrantSchema,
  MarketingMutationResultSchema,
  MarketingMutationSchema,
  MarketingTimeZoneSchema,
  MarketingWorkspaceSchema,
} from '../marketing.js';

describe('Marketing v1 contract fixture', () => {
  it('provides workspace, account, campaign and valid scoped grants', () => {
    const workspace = MarketingWorkspaceSchema.parse(fixture.workspace);
    const account = MarketingAccountSchema.parse(fixture.account);
    const campaign = MarketingCampaignSchema.parse(fixture.campaign);

    expect(account.workspaceId).toBe(workspace.id);
    expect(campaign.workspaceId).toBe(workspace.id);
    for (const entry of fixture.grants) {
      const grant = MarketingGrantSchema.parse(entry);
      expect(grant.workspaceId).toBe(workspace.id);
      if (grant.scope === 'account') expect(grant.accountId).toBe(account.accountId);
    }
  });

  it('uses shared requests and responses for the four publishing steps', () => {
    const { steps } = fixture.scenarios.publish;
    const drafts = steps.map(({ actorId, request, response }) => {
      const mutation = MarketingMutationSchema.parse(request);
      expect(fixture.grants).toContainEqual(
        expect.objectContaining({
          actorId,
          scope: 'account',
          workspaceId: mutation.workspaceId,
          accountId: mutation.accountId,
          permissions: expect.arrayContaining([mutation.operation]),
        })
      );

      const result = MarketingMutationResultSchema.parse(response);
      if (!result.ok) throw new Error('Expected a successful mutation');
      return result.draft;
    });

    expect(drafts.map((draft) => draft.status)).toEqual([
      'draft',
      'approved',
      'scheduled',
      'published',
    ]);
    expect(drafts.map((draft) => draft.revision)).toEqual([1, 2, 3, 4]);
    expect(drafts.map((draft) => draft.contentRevision)).toEqual([1, 1, 1, 1]);
    for (const draft of drafts) {
      expect(draft).toMatchObject({
        draftId: drafts[0].draftId,
        campaignCode: drafts[0].campaignCode,
        postCode: drafts[0].postCode,
      });
    }
  });

  it('shows that editing invalidates approval and scheduling and that a stale request conflicts', () => {
    const { initialDraft, steps } = fixture.scenarios.editScheduledDraft;
    const scheduled = MarketingDraftSchema.parse(initialDraft);

    const edit = MarketingMutationSchema.parse(steps[0].request);
    expect(edit).toMatchObject({ operation: 'draft.edit', expectedRevision: scheduled.revision });

    const edited = MarketingMutationResultSchema.parse(steps[0].response);
    if (!edited.ok) throw new Error('Expected the edit to succeed');
    expect(edited.draft).toMatchObject({
      status: 'draft',
      approval: null,
      revision: scheduled.revision + 1,
      contentRevision: scheduled.contentRevision + 1,
    });
    expect(edited.draft).not.toHaveProperty('schedule');

    const stale = MarketingMutationSchema.parse(steps[1].request);
    expect(stale).toMatchObject({
      operation: 'draft.approve',
      expectedRevision: scheduled.revision,
    });
    expect(MarketingMutationResultSchema.parse(steps[1].response)).toMatchObject({
      ok: false,
      error: {
        code: 'REVISION_CONFLICT',
        expectedRevision: scheduled.revision,
        currentRevision: edited.draft.revision,
      },
    });
  });

  it('rejects stale approvals, conflicting lifecycle state and non-IANA offsets', () => {
    const { initialDraft } = fixture.scenarios.editScheduledDraft;

    expect(MarketingDraftSchema.safeParse({ ...initialDraft, contentRevision: 2 }).success).toBe(
      false
    );
    expect(
      MarketingDraftSchema.safeParse({ ...initialDraft, status: 'draft', approval: null }).success
    ).toBe(false);
    expect(MarketingTimeZoneSchema.safeParse('+07:00').success).toBe(false);
    expect(MarketingTimeZoneSchema.safeParse('Mars/Olympus').success).toBe(false);
  });
});
