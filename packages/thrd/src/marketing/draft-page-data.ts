import type { MarketingDraft } from '../types/marketing.js';
import type { MarketingActor } from './accounts.js';
import type { MarketingApp } from './app.js';
import { replaceLandingLinks } from './attribution-link.js';
import type { DraftScope } from './draft-store.js';
import { check } from './http.js';
import { isProfileOutdated, type MarketingProfile } from './profiles.js';
import { requiresPublicationReference, type ScheduledJob } from './scheduler.js';

export const draftLabels = {
  draft: 'Bản nháp',
  approved: 'Đã duyệt',
  scheduled: 'Đã hẹn giờ',
  published: 'Đã đăng',
} satisfies Record<MarketingDraft['status'], string>;

export const jobLabels = {
  pending: 'Đang chờ',
  preparing: 'Đang chuẩn bị',
  dispatching: 'Đang gửi đến Threads',
  confirming: 'Đang xác nhận bài đã đăng',
  retrying: 'Chờ thử lại',
  reconnecting: 'Cần kết nối lại',
  needs_review: 'Cần kiểm tra trên Threads',
  failed: 'Đăng thất bại',
  published: 'Đã đăng',
  canceled: 'Đã hủy',
} satisfies Record<ScheduledJob['status'], string>;

export interface ProfileChoices {
  options: Array<{ value: string; label: string }>;
  selected: string;
}

export interface DraftSummary {
  draft: MarketingDraft;
  needsReview: boolean;
  outdated: boolean;
}

export interface DraftReviewResolution {
  threadsPostId?: string;
  canConfirmUnpublished: boolean;
}

export interface DraftTracking {
  url: string;
  canApply: boolean;
}

export async function draftCollection(
  app: MarketingApp,
  actor: MarketingActor,
  scope: DraftScope
): Promise<{ drafts: DraftSummary[]; profiles: MarketingProfile[] }> {
  const { workspaceId } = scope;
  const [{ drafts }, jobs, profiles] = await Promise.all([
    app.drafts.list(actor.actorId, scope).then(check),
    app.scheduler.list(actor.actorId, scope),
    app.profiles.list(workspaceId),
  ]);
  const reviewIds = new Set(
    jobs.filter((job) => job.status === 'needs_review').map((job) => job.draftId)
  );
  return {
    profiles,
    drafts: drafts.map((draft) => ({
      draft,
      needsReview: reviewIds.has(draft.draftId),
      outdated: Boolean(draft.profile && isProfileOutdated(profiles, workspaceId, draft.profile)),
    })),
  };
}

export async function draftForReview(
  app: MarketingApp,
  actor: MarketingActor,
  scope: DraftScope,
  draftId: string
) {
  const { workspaceId, accountId } = scope;
  const { draft } = check(await app.drafts.get(actor.actorId, { ...scope, draftId }));
  const allows = (permission: 'draft.edit' | 'draft.approve' | 'draft.schedule') =>
    app.accounts.authorize(actor, workspaceId, accountId, permission);
  const [accountJobs, trackingUrl, profiles, canEditStatus, canApprove, canScheduleStatus, owner] =
    await Promise.all([
      app.scheduler.list(actor.actorId, scope),
      app.attribution.trackingUrl(workspaceId, accountId, draftId),
      app.profiles.list(workspaceId),
      draft.status !== 'published' && allows('draft.edit'),
      draft.status === 'draft' && allows('draft.approve'),
      (draft.status === 'approved' || draft.status === 'scheduled') && allows('draft.schedule'),
      app.accounts.isOwner(actor, workspaceId),
    ]);
  const jobs = accountJobs.filter((job) => job.draftId === draftId);
  const reviewJob = jobs.find((job) => job.status === 'needs_review');
  const canEdit = !reviewJob && canEditStatus;
  return {
    draft,
    jobs,
    needsReview: Boolean(reviewJob),
    reviewResolution:
      reviewJob && owner
        ? {
            threadsPostId: reviewJob.threadsPostId,
            canConfirmUnpublished: !requiresPublicationReference(reviewJob),
          }
        : undefined,
    tracking: trackingUrl
      ? {
          url: trackingUrl,
          canApply:
            canEdit &&
            (trackingUrl !== draft.content.linkUrl ||
              replaceLandingLinks(draft.content.text, trackingUrl, draft) !== draft.content.text),
        }
      : undefined,
    outdated: Boolean(draft.profile && isProfileOutdated(profiles, workspaceId, draft.profile)),
    editProfiles: canEdit ? profiles : undefined,
    canApprove,
    canSchedule: !reviewJob && canScheduleStatus,
  };
}

export function profileChoices(
  profiles: readonly MarketingProfile[],
  draft?: MarketingDraft
): ProfileChoices {
  const profile = draft?.profile;
  const selected = profile ? `${profile.profileId}:${profile.profileVersion}` : '';
  const options = profiles.map(({ profileId, version, content: { name } }) => ({
    value: `${profileId}:${version}`,
    label: `${name} · Phiên bản ${version}`,
  }));
  if (!profile) options.unshift({ value: '', label: 'Chưa chọn hồ sơ' });
  else if (!options.some(({ value }) => value === selected)) {
    const name =
      profiles.find((item) => item.profileId === profile.profileId)?.content.name ?? 'Hồ sơ';
    options.unshift({
      value: selected,
      label: `${name} · Giữ phiên bản ${profile.profileVersion}`,
    });
  }
  return { options, selected };
}
