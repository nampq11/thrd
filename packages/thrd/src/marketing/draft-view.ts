import { randomUUID } from 'node:crypto';
import type { MarketingCampaign, MarketingDraft } from '../types/marketing.js';
import { profileChoices } from './draft-page-data.js';
import { escapeHtml, field, hidden, postForm } from './page.js';
import type { MarketingProfile } from './profiles.js';
import { formatScheduledPostText } from './scheduler.js';

type DraftFormInput = {
  action: string;
  csrf: string;
  profiles: readonly MarketingProfile[];
} & (
  | { draft: MarketingDraft; campaigns?: readonly MarketingCampaign[] }
  | { draft?: undefined; campaigns: readonly MarketingCampaign[] }
);

function option(value: string, label: string, selected = false): string {
  return `<option value="${escapeHtml(value)}"${selected ? ' selected' : ''}>${escapeHtml(label)}</option>`;
}

export function renderDraftForm(input: DraftFormInput): string {
  const { action, csrf, profiles } = input;
  if (input.draft?.status === 'published') return '';
  if (!input.draft && !input.campaigns.length) {
    return '<p>Tạo một chiến dịch trước khi soạn bài.</p>';
  }

  const content = input.draft?.content;
  const { options, selected } = profileChoices(profiles, input.draft);
  const profileOptions = options.map(({ value, label }) =>
    option(value, label, value === selected)
  );

  const campaignField = input.draft
    ? hidden('expectedRevision', input.draft.revision)
    : `<label>Chiến dịch<select name="campaignId" required>${input.campaigns.map((item) => option(item.campaignId, item.name)).join('')}</select></label>`;
  const fields = [
    hidden('intent', input.draft ? 'edit' : 'create'),
    hidden('idempotencyKey', randomUUID()),
    campaignField,
    `<label>Hồ sơ sản phẩm<select name="profile">${profileOptions.join('')}</select></label>`,
    field('Mục tiêu', 'objective', 'text', content?.objective),
    `<label>Nội dung<textarea name="text" rows="6" required>${escapeHtml(content?.text ?? '')}</textarea></label>`,
    `<label>Tệp đính kèm<select name="mediaType">${option('', 'Không có')}${option('image', 'Ảnh', content?.media?.type === 'image')}${option('video', 'Video', content?.media?.type === 'video')}</select></label>`,
    field('URL tệp đính kèm', 'mediaUrl', 'url', content?.media?.url, false),
    field('Liên kết', 'linkUrl', 'url', content?.linkUrl, false),
    field('Lời kêu gọi hành động', 'callToAction', 'text', content?.callToAction, false),
    `<button type="submit">${input.draft ? 'Lưu thay đổi' : 'Tạo bản nháp'}</button>`,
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

const previewActions = [
  'M20.8 8.7c0 4.3-8.8 9.3-8.8 9.3S3.2 13 3.2 8.7a4.5 4.5 0 0 1 8.8-1.2 4.5 4.5 0 0 1 8.8 1.2Z',
  'M20 11a8 8 0 0 1-8 8 8 8 0 0 1-3.7-.9L4 19l.9-4.3A8 8 0 1 1 20 11Z',
  'M4 8h14l-3-3m3 3-3 3M20 16H6l3 3m-3-3 3-3',
  'm3 10 18-7-7 18-3.4-7.6L3 10Zm7.6 3.4L21 3',
]
  .map(
    (path) =>
      `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`
  )
  .join('');

export function renderDraftPreview(draft: MarketingDraft, username: string): string {
  const { content } = draft;
  const media = content.media;
  const attachment =
    media && /^https?:\/\//i.test(media.url)
      ? `<a class="attachment-link" href="${escapeHtml(media.url)}" rel="noreferrer noopener" target="_blank"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13 4h7v7m0-7-9 9m7 0v7H4V6h7"/></svg>${media.type === 'image' ? 'Xem ảnh đính kèm' : 'Xem video đính kèm'}</a>`
      : '';
  const initial = Array.from(username)[0]?.toUpperCase() ?? '';
  return `<section class="preview-panel" aria-labelledby="preview-heading">
    <header class="preview-heading"><h2 id="preview-heading">Xem trước · Phiên bản ${draft.revision}</h2><p class="muted">Hiển thị nội dung đã lưu.</p></header>
    <article class="thread-preview" aria-label="Bài viết Threads xem trước">
      <header class="thread-preview-label">Threads</header>
      <div class="thread-post">
        <span class="thread-avatar" aria-hidden="true">${escapeHtml(initial)}</span>
        <div><strong>@${escapeHtml(username)}</strong><p class="post-text">${escapeHtml(formatScheduledPostText(content))}</p>${attachment}<div class="thread-actions" aria-hidden="true">${previewActions}</div></div>
      </div>
    </article>
  </section>`;
}
