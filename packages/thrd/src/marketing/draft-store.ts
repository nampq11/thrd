import type {
  MarketingCampaign,
  MarketingDraft,
  MarketingError,
  MarketingMutationResult,
} from '../types/marketing.js';
import type { ScheduledJob } from './scheduler.js';
import type { Experiment } from './experiments.js';
import type { MarketingStore } from './store.js';

type MutationFailure = Extract<MarketingMutationResult, { ok: false }>;
export type DraftScope = Pick<MarketingDraft, 'workspaceId' | 'accountId'>;
export type DraftLocation = DraftScope & Pick<MarketingDraft, 'draftId'>;

type IdempotentRequest = DraftScope & { operation: string; idempotencyKey: string };

export interface DraftState {
  campaigns: MarketingCampaign[];
  drafts: MarketingDraft[];
  jobs: ScheduledJob[];
  experiments?: Experiment[];
  idempotency: Record<string, { request: string; draft: MarketingDraft }>;
}

export function draftSection(store: MarketingStore) {
  return store.section<DraftState>('drafts', () => ({
    campaigns: [],
    drafts: [],
    jobs: [],
    idempotency: {},
  }));
}

export function draftFailure(
  code: Exclude<MarketingError['code'], 'REVISION_CONFLICT'>,
  message: string
): MutationFailure {
  return { ok: false, error: { code, message } };
}

export function checkExpectedRevision(
  draft: MarketingDraft,
  expectedRevision: number
): MutationFailure | null {
  if (draft.revision === expectedRevision) return null;
  return {
    ok: false,
    error: {
      code: 'REVISION_CONFLICT',
      message: 'The draft changed since it was loaded.',
      expectedRevision,
      currentRevision: draft.revision,
    },
  };
}

export function findDraft(state: DraftState, location: DraftLocation): MarketingDraft | undefined {
  return state.drafts.find(
    (draft) =>
      draft.workspaceId === location.workspaceId &&
      draft.accountId === location.accountId &&
      draft.draftId === location.draftId
  );
}

export function saveDraft(state: DraftState, draft: MarketingDraft): void {
  const index = state.drafts.findIndex((item) => item.draftId === draft.draftId);
  if (index < 0) state.drafts.push(draft);
  else state.drafts[index] = draft;
}

// Call under the draft section's transaction, after checking the actor's current grants.
export async function applyIdempotency(
  state: DraftState,
  actorId: string,
  request: IdempotentRequest,
  change: () => MarketingMutationResult | Promise<MarketingMutationResult>
): Promise<MarketingMutationResult> {
  const { workspaceId, accountId, operation, idempotencyKey } = request;
  const key = JSON.stringify([actorId, workspaceId, accountId, operation, idempotencyKey]);
  const fingerprint = JSON.stringify(request);
  const original = state.idempotency[key];
  if (original) {
    return original.request === fingerprint
      ? { ok: true, draft: original.draft }
      : draftFailure('IDEMPOTENCY_CONFLICT', 'This idempotency key belongs to another request.');
  }
  const result = await change();
  if (result.ok) state.idempotency[key] = { request: fingerprint, draft: result.draft };
  return result;
}
