import { escapeHtml, hidden, postForm } from './page.js';
import type { MarketingProfile, MarketingProfileInput } from './profiles.js';

export function renderProfileStartForm(action: string): string {
  return `<form method="get" action="${escapeHtml(action)}">
    <label for="profile-start-url">URL sản phẩm</label>
    <input type="url" id="profile-start-url" name="sourceUrl" placeholder="https://betterwithan.com/" maxlength="2048" required>
    <button type="submit">Dùng URL</button>
    <a href="${escapeHtml(action)}">Điền tay</a>
  </form>`;
}

interface ProfileForm {
  action: string;
  csrf: string;
  values: MarketingProfileInput;
  profile?: Pick<MarketingProfile, 'profileId' | 'version'>;
}

function renderFaq(index: number, value?: MarketingProfileInput['faq'][number]): string {
  return `<fieldset>
    <legend>Câu hỏi thường gặp ${index + 1}</legend>
    <label for="faq-question-${index}">Câu hỏi</label>
    <input id="faq-question-${index}" name="faqQuestion" value="${escapeHtml(value?.question ?? '')}" maxlength="300">
    <label for="faq-answer-${index}">Trả lời</label>
    <textarea id="faq-answer-${index}" name="faqAnswer" rows="2" maxlength="2000">${escapeHtml(value?.answer ?? '')}</textarea>
  </fieldset>`;
}

export function renderProfileForm({ action, csrf, values, profile }: ProfileForm): string {
  const visibleFaq = Math.min(20, Math.max(1, values.faq.length + 1));
  const faq = Array.from({ length: 20 }, (_, index) => renderFaq(index, values.faq[index]));
  const moreFaq =
    visibleFaq < 20
      ? `<details><summary>Thêm câu hỏi</summary>${faq.slice(visibleFaq).join('')}</details>`
      : '';
  return postForm(
    action,
    csrf,
    `${profile ? hidden('profileId', profile.profileId) + hidden('expectedVersion', profile.version) : ''}
    <label for="profile-name">Tên sản phẩm</label>
    <input id="profile-name" name="name" value="${escapeHtml(values.name)}" maxlength="120" required>
    <label for="profile-description">Thông tin sản phẩm</label>
    <textarea id="profile-description" name="description" rows="3" maxlength="3000" required>${escapeHtml(values.description)}</textarea>
    <label for="profile-source">Nguồn thông tin (tùy chọn)</label>
    <input type="url" id="profile-source" name="sourceUrl" value="${escapeHtml(values.sourceUrl ?? '')}" maxlength="2048">
    <label for="profile-audience">Đối tượng</label>
    <textarea id="profile-audience" name="audience" rows="2" maxlength="1000" required>${escapeHtml(values.audience)}</textarea>
    <label for="profile-voice">Giọng thương hiệu</label>
    <textarea id="profile-voice" name="voice" rows="2" maxlength="1000" required>${escapeHtml(values.voice)}</textarea>
    <label for="profile-cta">Lời kêu gọi hành động</label>
    <input id="profile-cta" name="callToAction" value="${escapeHtml(values.callToAction)}" maxlength="500" required>
    ${faq.slice(0, visibleFaq).join('')}${moreFaq}
    <label for="profile-avoid">Điều cần tránh (mỗi mục một dòng)</label>
    <textarea id="profile-avoid" name="avoid" rows="3">${escapeHtml(values.avoid.join('\n'))}</textarea>
    <label for="profile-offer">Ưu đãi (tùy chọn)</label>
    <textarea id="profile-offer" name="offerText" rows="2" maxlength="1000">${escapeHtml(values.offer?.text ?? '')}</textarea>
    <label for="profile-expiration">Ngày hết hạn ưu đãi (tùy chọn)</label>
    <input type="date" id="profile-expiration" name="offerExpiresOn" value="${escapeHtml(values.offer?.expiresOn ?? '')}">
    <label><input type="checkbox" name="confirmed" value="yes" required> Tôi đã kiểm tra các thông tin trong hồ sơ.</label>
    <button type="submit">${profile ? 'Xác nhận và lưu phiên bản mới' : 'Xác nhận và lưu hồ sơ'}</button>
  `
  );
}

export function parseProfileForm(form: URLSearchParams) {
  const get = (name: string) => (form.get(name) ?? '').trim();
  const sourceUrl = get('sourceUrl');
  const offerText = get('offerText');
  const expiresOn = get('offerExpiresOn');
  const questions = form.getAll('faqQuestion');
  const answers = form.getAll('faqAnswer');
  const faq = Array.from({ length: Math.max(questions.length, answers.length) }, (_, index) => ({
    question: (questions[index] ?? '').trim(),
    answer: (answers[index] ?? '').trim(),
  })).filter(({ question, answer }) => question || answer);
  const content: MarketingProfileInput = {
    name: get('name'),
    description: get('description'),
    audience: get('audience'),
    voice: get('voice'),
    callToAction: get('callToAction'),
    faq,
    avoid: get('avoid')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
    ...(sourceUrl && { sourceUrl }),
    ...((offerText || expiresOn) && {
      offer: { text: offerText, expiresOn: expiresOn || undefined },
    }),
  };
  const profileId = get('profileId');
  const expectedVersion = get('expectedVersion');
  return {
    confirmed: get('confirmed') === 'yes',
    content,
    ...((profileId || expectedVersion) && { profileId, expectedVersion: Number(expectedVersion) }),
  };
}
