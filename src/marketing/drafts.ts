import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  MarketingAccountPermissionSchema,
  MarketingAccountSchema,
  MarketingCampaignSchema,
  MarketingMutationSchema,
  type MarketingCampaign,
  type MarketingDraft,
  type MarketingDraftProfile,
  type MarketingError,
  type MarketingMutation,
  type MarketingMutationResult,
} from '../types/marketing.js';
import {
  applyIdempotency,
  checkExpectedRevision,
  draftFailure,
  draftSection,
  findDraft,
  saveDraft,
  type DraftLocation,
  type DraftScope,
  type DraftState,
} from './draft-store.js';
import type { MarketingProfile } from './profiles.js';
import { cancelDraftScheduleForEdit } from './scheduler.js';
import type { MarketingStore, StoreSection } from './store.js';

type WorkspaceScope = Pick<MarketingCampaign, 'workspaceId'>;
type CampaignInput = WorkspaceScope & Pick<MarketingCampaign, 'name'>;
type DraftMutation = Extract<
  MarketingMutation,
  { operation: 'draft.create' | 'draft.edit' | 'draft.approve' }
>;
type AccountPermission = z.infer<typeof MarketingAccountPermissionSchema>;
type Result<T> = ({ ok: true } & T) | { ok: false; error: MarketingError };

const workspaceSchema = MarketingCampaignSchema.pick({ workspaceId: true });
const campaignInputSchema = MarketingCampaignSchema.pick({ workspaceId: true, name: true });
const scopeSchema = MarketingAccountSchema.pick({ workspaceId: true, accountId: true });
const locationSchema = scopeSchema.extend({ draftId: workspaceSchema.shape.workspaceId });

interface DraftServiceOptions {
  authorizeAccount: (
    actorId: string,
    workspaceId: string,
    accountId: string,
    permission: AccountPermission
  ) => Promise<boolean> | boolean;
  authorizeWorkspace: (actorId: string, workspaceId: string) => Promise<boolean> | boolean;
  authorizeCampaignCreation: (actorId: string, workspaceId: string) => Promise<boolean> | boolean;
  findProfile: (
    workspaceId: string,
    profile: MarketingDraftProfile
  ) => MarketingProfile | undefined | Promise<MarketingProfile | undefined>;
  now?: () => Date;
}

export class DraftService {
  private readonly section: StoreSection<DraftState>;

  constructor(
    store: MarketingStore,
    private readonly options: DraftServiceOptions
  ) {
    this.section = draftSection(store);
  }

  async list(
    actorId: string | undefined,
    scope: DraftScope
  ): Promise<Result<{ drafts: MarketingDraft[] }>> {
    if (!actorId) return draftFailure('UNAUTHENTICATED', 'Sign in to read drafts.');
    if (!scopeSchema.safeParse(scope).success)
      return draftFailure('INVALID_INPUT', 'Invalid account.');
    if (!(await this.canAccess(actorId, scope, 'draft.read'))) {
      return draftFailure('FORBIDDEN', 'Draft access denied for this account.');
    }
    const { drafts } = await this.section.read();
    return {
      ok: true,
      drafts: drafts.filter(
        (draft) => draft.workspaceId === scope.workspaceId && draft.accountId === scope.accountId
      ),
    };
  }

  async get(
    actorId: string | undefined,
    location: DraftLocation
  ): Promise<Result<{ draft: MarketingDraft }>> {
    if (!actorId) return draftFailure('UNAUTHENTICATED', 'Sign in to read a draft.');
    if (!locationSchema.safeParse(location).success)
      return draftFailure('INVALID_INPUT', 'Invalid draft ID.');
    if (!(await this.canAccess(actorId, location, 'draft.read'))) {
      return draftFailure('FORBIDDEN', 'Draft access denied for this account.');
    }
    const draft = findDraft(await this.section.read(), location);
    return draft ? { ok: true, draft } : draftFailure('NOT_FOUND', 'Draft not found.');
  }

  async listCampaigns(
    actorId: string | undefined,
    scope: WorkspaceScope
  ): Promise<Result<{ campaigns: MarketingCampaign[] }>> {
    if (!actorId) return draftFailure('UNAUTHENTICATED', 'Sign in to read campaigns.');
    if (!workspaceSchema.safeParse(scope).success)
      return draftFailure('INVALID_INPUT', 'Invalid workspace.');
    if (!(await this.options.authorizeWorkspace(actorId, scope.workspaceId))) {
      return draftFailure('FORBIDDEN', 'Campaign access denied for this workspace.');
    }
    const { campaigns } = await this.section.read();
    return {
      ok: true,
      campaigns: campaigns.filter((campaign) => campaign.workspaceId === scope.workspaceId),
    };
  }

  async createCampaign(
    actorId: string | undefined,
    input: CampaignInput
  ): Promise<Result<{ campaign: MarketingCampaign }>> {
    if (!actorId) return draftFailure('UNAUTHENTICATED', 'Sign in to create a campaign.');
    const parsed = campaignInputSchema.safeParse(input);
    if (!parsed.success) return draftFailure('INVALID_INPUT', 'Enter a name for the campaign.');
    const { workspaceId, name } = parsed.data;
    return this.section.transact(async (state) => {
      if (!(await this.options.authorizeCampaignCreation(actorId, workspaceId))) {
        return draftFailure('FORBIDDEN', 'Only workspace owners can create campaigns.');
      }
      const campaign: MarketingCampaign = {
        workspaceId,
        campaignId: `campaign_${randomUUID()}`,
        campaignCode: randomUUID(),
        name,
      };
      state.campaigns.push(campaign);
      return { ok: true, campaign };
    });
  }

  async mutate(actorId: string | undefined, request: unknown): Promise<MarketingMutationResult> {
    if (!actorId) return draftFailure('UNAUTHENTICATED', 'Sign in to change a draft.');
    const parsed = MarketingMutationSchema.safeParse(request);
    if (!parsed.success) return draftFailure('INVALID_INPUT', parsed.error.issues[0].message);
    const change = parsed.data;
    if (
      change.operation !== 'draft.create' &&
      change.operation !== 'draft.edit' &&
      change.operation !== 'draft.approve'
    ) {
      return draftFailure('INVALID_INPUT', 'This operation belongs to the publishing schedule.');
    }

    return this.section.transact(async (state) => {
      if (!(await this.canAccess(actorId, change, change.operation))) {
        return draftFailure('FORBIDDEN', 'This action is not permitted for the account.');
      }
      return applyIdempotency(state, actorId, change, async () => {
        const profile = 'profile' in change ? change.profile : undefined;
        if (profile && !(await this.options.findProfile(change.workspaceId, profile))) {
          return draftFailure('NOT_FOUND', 'Product profile version not found.');
        }
        return this.applyMutation(state, actorId, change);
      });
    });
  }

  private canAccess(actorId: string, scope: DraftScope, permission: AccountPermission) {
    return this.options.authorizeAccount(actorId, scope.workspaceId, scope.accountId, permission);
  }

  private applyMutation(
    state: DraftState,
    actorId: string,
    change: DraftMutation
  ): MarketingMutationResult {
    if (change.operation === 'draft.create') {
      const campaign = state.campaigns.find(
        (item) => item.workspaceId === change.workspaceId && item.campaignId === change.campaignId
      );
      if (!campaign) return draftFailure('NOT_FOUND', 'Campaign not found.');
      const draft: MarketingDraft = {
        workspaceId: change.workspaceId,
        accountId: change.accountId,
        draftId: `draft_${randomUUID()}`,
        campaignId: campaign.campaignId,
        campaignCode: campaign.campaignCode,
        postCode: randomUUID(),
        revision: 1,
        contentRevision: 1,
        content: change.content,
        ...(change.profile ? { profile: change.profile } : {}),
        status: 'draft',
        approval: null,
      };
      saveDraft(state, draft);
      return { ok: true, draft };
    }

    const current = findDraft(state, change);
    if (!current) return draftFailure('NOT_FOUND', 'Draft not found.');
    const conflict = checkExpectedRevision(current, change.expectedRevision);
    if (conflict) return conflict;

    if (change.operation === 'draft.edit') {
      if (current.status === 'published')
        return draftFailure('INVALID_STATE', 'A published draft cannot be edited.');
      if (
        current.status === 'scheduled' &&
        !cancelDraftScheduleForEdit(state, current.draftId, this.options.now?.().getTime())
      ) {
        return draftFailure(
          'INVALID_STATE',
          'Resolve the scheduled publication before editing this draft.'
        );
      }
      const draft: MarketingDraft & { schedule?: unknown } = {
        ...current,
        revision: current.revision + 1,
        contentRevision: current.contentRevision + 1,
        content: change.content,
        ...(change.profile ? { profile: change.profile } : {}),
        approval: null,
        status: 'draft',
      };
      delete draft.schedule;
      saveDraft(state, draft);
      return { ok: true, draft };
    }

    if (current.status !== 'draft')
      return draftFailure('INVALID_STATE', 'Only a draft awaiting review can be approved.');
    const now = this.options.now?.() ?? new Date();
    const draft: MarketingDraft = {
      ...current,
      revision: current.revision + 1,
      status: 'approved',
      approval: {
        actorId,
        contentRevision: current.contentRevision,
        approvedAt: now.toISOString(),
      },
    };
    saveDraft(state, draft);
    return { ok: true, draft };
  }
}
