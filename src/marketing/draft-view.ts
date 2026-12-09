import { randomUUID } from 'node:crypto';
import type { MarketingCampaign, MarketingDraft } from '../types/marketing.js';
import { escapeHtml, field, hidden, postForm } from './page.js';
import type { MarketingProfile } from './profiles.js';
import { formatScheduledPostText } from './scheduler.js';

interface DraftFormInput {
  action: string;
  csrf: string;
  campaigns: readonly MarketingCampaign[];
  profiles: readonly MarketingProfile[];
  draft?: MarketingDraft;
}

function option(value: string, label: string, selected = false): string {
  return `<option value="${escapeHtml(value)}"${selected ? ' selected' : ''}>${escapeHtml(label)}</option>`;
}

export function renderDraftForm({
  action,
  csrf,
  campaigns,
  profiles,
  draft,
}: DraftFormInput): string {
  if (draft?.status === 'published') return '';
  if (!draft && !campaigns.length) return '<p>Tạo một chiến dịch trước khi soạn bài.</p>';

  const content = draft?.content;
  const profile = draft?.profile;
  const selectedProfile = profile ? `${profile.profileId}:${profile.profileVersion}` : '';
  const profileOptions = profiles.map(({ profileId, version, content: { name } }) => {
    const value = `${profileId}:${version}`;
    return option(value, `${name} · Phiên bản ${version}`, selectedProfile === value);
  });
  if (
    profile &&
    !profiles.some(
      (item) => item.profileId === profile.profileId && item.version === profile.profileVersion
    )
  ) {
    const name =
      profiles.find((item) => item.profileId === profile.profileId)?.content.name ?? 'Hồ sơ';
    profileOptions.unshift(
      option(selectedProfile, `${name} · Giữ phiên bản ${profile.profileVersion}`, true)
    );
  }

  const campaignField = draft
    ? hidden('expectedRevision', draft.revision)
    : `<label>Chiến dịch<select name="campaignId" required>${campaigns.map((item) => option(item.campaignId, item.name)).join('')}</select></label>`;
  const fields = [
    hidden('intent', draft ? 'edit' : 'create'),
    hidden('idempotencyKey', randomUUID()),
    campaignField,
    `<label>Hồ sơ sản phẩm<select name="profile">${profile ? '' : option('', 'Chưa chọn hồ sơ')}${profileOptions.join('')}</select></label>`,
    field('Mục tiêu', 'objective', 'text', content?.objective),
    `<label>Nội dung<textarea name="text" rows="6" required>${escapeHtml(content?.text ?? '')}</textarea></label>`,
    `<label>Tệp đính kèm<select name="mediaType">${option('', 'Không có')}${option('image', 'Ảnh', content?.media?.type === 'image')}${option('video', 'Video', content?.media?.type === 'video')}</select></label>`,
    field('URL tệp đính kèm', 'mediaUrl', 'url', content?.media?.url, false),
    field('Liên kết', 'linkUrl', 'url', content?.linkUrl, false),
    field('Lời kêu gọi hành động', 'callToAction', 'text', content?.callToAction, false),
    `<button type="submit">${draft ? 'Lưu thay đổi' : 'Tạo bản nháp'}</button>`,
  ];
  return postForm(action, csrf, fields.join(''));
}

export function parseDraftForm(form: URLSearchParams) {
  const mediaType = form.get('mediaType') ?? '';
  const mediaUrl = form.get('mediaUrl')?.trim() ?? '';
  const selectedProfile = form.get('profile');
  const [profileId, profileVersion] = selectedProfile?.split(':') ?? [];
  return {
    content: {
      objective: form.get('objective') ?? '',
      text: form.get('text') ?? '',
      media: mediaType || mediaUrl ? { type: mediaType, url: mediaUrl } : undefined,
      linkUrl: form.get('linkUrl')?.trim() || undefined,
      callToAction: form.get('callToAction')?.trim() || undefined,
    },
    profile: selectedProfile ? { profileId, profileVersion: Number(profileVersion) } : undefined,
  };
}

export function renderDraftPreview(draft: MarketingDraft): string {
  const { content } = draft;
  const media = content.media;
  const attachment =
    media && /^https?:\/\//i.test(media.url)
      ? `<p><a href="${escapeHtml(media.url)}" rel="noreferrer noopener" target="_blank">${media.type === 'image' ? 'Xem ảnh đính kèm' : 'Xem video đính kèm'}</a></p>`
      : '';
  return `<p class="post-text">${escapeHtml(formatScheduledPostText(content))}</p>${attachment}`;
}
