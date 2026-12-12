import type { MarketingDraft } from '../types/marketing.js';
import type { MarketingActor } from './accounts.js';
import type { MarketingApp } from './app.js';
import { replaceLandingLinks } from './attribution-link.js';
import type { DraftScope } from './draft-store.js';
import { check } from './http.js';
import { requiresPublicationReference } from './scheduler.js';
import type { MarketingProfile } from './profiles.js';

export const draftLabels = {
  draft: 'Bản nháp',
  approved: 'Đã duyệt',
  scheduled: 'Đã hẹn giờ',
  published: 'Đã đăng',
};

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
};

export async function draftCollection(app: MarketingApp, actor: MarketingActor, scope: DraftScope) {
  const { workspaceId } = scope;
  const [{ drafts }, jobs] = await Promise.all([
    app.drafts.list(actor.actorId, scope).then(check),
    app.scheduler.list(actor.actorId, scope),
  ]);
  const reviewIds = new Set(
    jobs.filter((job) => job.status === 'needs_review').map((job) => job.draftId)
  );
  return Promise.all(
    drafts.map(async (draft) => ({
      draft,
      needsReview: reviewIds.has(draft.draftId),
      outdated: Boolean(
        draft.profile && (await app.profiles.isOutdated(workspaceId, draft.profile))
      ),
    }))
  );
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
  const [accountJobs, tracking, canEditStatus, canApprove, canScheduleStatus, owner, outdated] =
    await Promise.all([
      app.scheduler.list(actor.actorId, scope),
      app.attribution.trackingUrl(workspaceId, accountId, draftId),
      draft.status !== 'published' && allows('draft.edit'),
      draft.status === 'draft' && allows('draft.approve'),
      (draft.status === 'approved' || draft.status === 'scheduled') && allows('draft.schedule'),
      app.accounts.isOwner(actor, workspaceId),
      draft.profile && app.profiles.isOutdated(workspaceId, draft.profile),
    ]);
  const jobs = accountJobs.filter((job) => job.draftId === draftId);
  const reviewJob = jobs.find((job) => job.status === 'needs_review');
  const canEdit = !reviewJob && canEditStatus;
  return {
    draft,
    jobs,
    reviewJob,
    tracking,
    outdated,
    canEdit,
    canApprove,
    canSchedule: !reviewJob && canScheduleStatus,
    canConfirmPublished: Boolean(reviewJob && owner),
    canConfirmUnpublished: Boolean(reviewJob && owner && !requiresPublicationReference(reviewJob)),
    canTrack: Boolean(
      tracking &&
      canEdit &&
      (tracking !== draft.content.linkUrl ||
        replaceLandingLinks(draft.content.text, tracking, draft) !== draft.content.text)
    ),
  };
}

export function profileChoices(profiles: readonly MarketingProfile[], draft?: MarketingDraft) {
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
