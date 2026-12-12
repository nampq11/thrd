import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseProfileForm, renderProfileForm, renderProfileStartForm } from './profile-form.js';
import { ProfileService, reviewProfile } from './profiles.js';
import { MarketingStore } from './store.js';

const workspaceId = 'example_workspace';
const actorId = 'example_marketer';
const sourceUrl = 'https://betterwithan.com/';

describe('marketing profiles', () => {
  let dataDirectory: string;
  let profiles: ProfileService;

  beforeEach(async () => {
    dataDirectory = await mkdtemp(join(tmpdir(), 'thrd-profiles-'));
    profiles = new ProfileService(new MarketingStore(dataDirectory));
  });

  afterEach(async () => {
    await rm(dataDirectory, { recursive: true, force: true });
  });

  it('starts a manual or URL-backed review and requires explicit confirmation to store it', async () => {
    expect(reviewProfile()).toMatchObject({ name: '', faq: [], avoid: [] });
    expect(reviewProfile('https://example.com/product')).toMatchObject({
      name: 'example.com',
      description: '',
      sourceUrl: 'https://example.com/product',
    });
    expect(() => reviewProfile('javascript:alert(1)')).toThrow();
    expect(() => reviewProfile('https://user:password@example.com')).toThrow();

    const content = reviewProfile(sourceUrl);
    expect(content.sourceUrl).toBe(sourceUrl);
    expect(content.faq[0]?.answer).toContain('mặc định tắt');
    expect(content.faq[0]?.answer).toContain('Khi bạn chủ động bật khóa');
    expect(content.faq[0]?.answer).toContain('xử lý từng lượt trong bộ nhớ');
    expect(content.avoid[0]).toContain('cam kết chẩn đoán, điều trị');

    await expect(
      profiles.confirm(workspaceId, actorId, { confirmed: false, content })
    ).rejects.toThrow();
    await expect(profiles.list(workspaceId)).resolves.toEqual([]);
    const saved = await profiles.confirm(workspaceId, actorId, { confirmed: true, content });
    expect(saved).toMatchObject({ workspaceId, confirmedBy: actorId, version: 1, content });
  });

  it('keeps immutable history, rejects concurrent changes, and only flags older versions in the same workspace', async () => {
    const content = reviewProfile(sourceUrl);
    const first = await profiles.confirm(workspaceId, actorId, { confirmed: true, content });
    const reference = { profileId: first.profileId, profileVersion: 1 };
    await expect(profiles.isOutdated(workspaceId, reference)).resolves.toBe(false);

    const update = {
      confirmed: true,
      profileId: first.profileId,
      expectedVersion: 1,
      content: { ...content, callToAction: 'Mở cuộc trò chuyện với An' },
    };
    const reopened = new ProfileService(new MarketingStore(dataDirectory));
    const [left, right] = await Promise.allSettled([
      profiles.confirm(workspaceId, actorId, update),
      reopened.confirm(workspaceId, actorId, update),
    ]);
    const success = [left, right].find((result) => result.status === 'fulfilled');
    const stale = [left, right].find((result) => result.status === 'rejected');
    expect(success?.status === 'fulfilled' && success.value).toMatchObject({
      version: 2,
      content: update.content,
    });
    expect(stale?.status === 'rejected' && stale.reason).toMatchObject({
      code: 'REVISION_CONFLICT',
      currentVersion: 2,
    });
    await expect(reopened.list(workspaceId)).resolves.toEqual([
      success?.status === 'fulfilled' && success.value,
    ]);
    await expect(reopened.get(workspaceId, first.profileId, 1)).resolves.toEqual(first);
    await expect(reopened.isOutdated(workspaceId, reference)).resolves.toBe(true);
    await expect(reopened.isOutdated('other_workspace', reference)).resolves.toBe(false);
    await expect(reopened.get('other_workspace', first.profileId)).resolves.toBeUndefined();
    await expect(reopened.confirm('other_workspace', actorId, update)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('round-trips review inputs from the form and escapes untrusted text', async () => {
    const content = reviewProfile(sourceUrl);
    const html = renderProfileForm({
      csrf: 'session"value',
      action: '/profiles',
      values: { ...content, name: '<script>alert(1)</script>' },
    });
    expect(html).toContain('value="session&quot;value"');
    expect(html).not.toContain('<script>');
    expect(html).toContain('name="confirmed" value="yes" required');
    expect(renderProfileStartForm('/profiles')).toContain('name="sourceUrl"');

    const fields = new URLSearchParams({
      name: content.name,
      description: content.description,
      audience: content.audience,
      voice: content.voice,
      callToAction: content.callToAction,
      sourceUrl,
      confirmed: 'yes',
      offerText: 'Dùng thử',
      offerExpiresOn: '2027-02-28',
      avoid: 'Điều một\r\n\r\nĐiều hai',
    });
    fields.append('faqQuestion', 'Có hỗ trợ tiếng Việt không?');
    fields.append('faqAnswer', 'Có.\nBạn có thể nhắn bằng tiếng Việt.');
    fields.append('faqQuestion', '');
    fields.append('faqAnswer', '');
    const stored = await profiles.confirm(workspaceId, actorId, parseProfileForm(fields));
    expect(stored.content).toMatchObject({
      sourceUrl,
      offer: { text: 'Dùng thử', expiresOn: '2027-02-28' },
      avoid: ['Điều một', 'Điều hai'],
      faq: [
        {
          question: 'Có hỗ trợ tiếng Việt không?',
          answer: 'Có.\nBạn có thể nhắn bằng tiếng Việt.',
        },
      ],
    });
    fields.set('offerExpiresOn', '2027-02-30');
    await expect(
      profiles.confirm(workspaceId, actorId, parseProfileForm(fields))
    ).rejects.toThrow();
  });
});
