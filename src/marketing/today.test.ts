import { expect, it, vi } from 'vitest';
import type { MarketingDraft } from '../types/marketing.js';
import type { MarketingActor, MarketingConnectedAccount } from './accounts.js';
import { reviewProfile } from './profiles.js';
import type { ScheduledJob } from './scheduler.js';
import { renderTodayDemo, renderTodayPage } from './today.js';

const workspace = { id: 'ws_test', name: 'Betterwithan', timeZone: 'Asia/Ho_Chi_Minh' };
const actor: MarketingActor = { actorId: 'owner', channel: 'web', sessionDigest: 'test-session' };
const now = new Date('2026-12-31T18:00:00Z');
const initialDraft: Extract<MarketingDraft, { status: 'draft' }> = {
  workspaceId: workspace.id,
  accountId: 'account_1',
  draftId: 'draft_1',
  campaignId: 'campaign',
  campaignCode: 'launch',
  postCode: 'beta',
  revision: 1,
  contentRevision: 1,
  content: { objective: 'Cần duyệt <script>', text: 'Bản xem trước' },
  status: 'draft',
  approval: null,
};
const approval = { actorId: 'owner', contentRevision: 1, approvedAt: '2026-12-30T00:00:00Z' };
const schedule = { publishAt: '2026-12-31T13:00:00Z', timeZone: 'UTC' };
const scheduledDraft: Extract<MarketingDraft, { status: 'scheduled' }> = {
  ...initialDraft,
  accountId: 'account_2',
  draftId: 'draft_2',
  content: { ...initialDraft.content, objective: 'Lịch gặp lỗi' },
  revision: 3,
  status: 'scheduled',
  approval,
  schedule,
};
const firstJob: ScheduledJob = {
  workspaceId: workspace.id,
  accountId: 'account_2',
  jobId: 'job_1',
  draftId: scheduledDraft.draftId,
  draftRevision: scheduledDraft.revision,
  status: 'failed',
  history: [],
  failures: 3,
  nextAttemptAt: schedule.publishAt,
  ...schedule,
};

it('links each task to its account or profile and reloads its latest status', async () => {
  let firstDraft: MarketingDraft = initialDraft;
  let secondDraft = scheduledDraft;
  let jobs = [firstJob];
  let unread: { id: string; username: string }[] = [{ id: 'reply_1', username: 'minh' }];
  // account_1 is healthy, account_2 was revoked, account_3 expires in exactly seven days and
  // account_4 one second later.
  const connected = (n: number, expiresAt: string): MarketingConnectedAccount => ({
    workspaceId: workspace.id,
    accountId: `account_${n}`,
    username: `profile_${n}`,
    threadsUserId: String(n),
    connectionStatus: 'connected',
    expiresAt,
  });
  let accounts = [
    connected(1, '2027-06-01T00:00:00Z'),
    { ...connected(2, '2027-06-01T00:00:00Z'), connectionStatus: 'reconnect' as const },
    connected(3, '2027-01-07T18:00:00Z'),
    connected(4, '2027-01-07T18:00:01Z'),
  ];
  const profile = (profileId: string, name: string, expiresOn: string) => ({
    workspaceId: workspace.id,
    profileId,
    version: 1,
    confirmedBy: actor.actorId,
    confirmedAt: approval.approvedAt,
    content: {
      ...reviewProfile('https://betterwithan.com'),
      name,
      offer: { text: 'Dùng thử', expiresOn },
    },
  });
  const services: Parameters<typeof renderTodayPage>[0] = {
    accounts: {
      listAccounts: vi.fn(async () => accounts),
      isOwner: async () => true,
    },
    drafts: {
      list: vi.fn(async (_, { accountId }) => ({
        ok: true as const,
        drafts: [
          ...(accountId === 'account_1' ? [firstDraft] : []),
          ...(accountId === 'account_2' ? [secondDraft] : []),
        ],
      })),
    },
    scheduler: { list: async (_, { accountId }) => (accountId === 'account_2' ? jobs : []) },
    profiles: {
      list: async () => [
        profile('profile_now', 'Đang hết hạn', '2027-01-01'),
        profile('profile_last', 'Ngày cuối kỳ', '2027-01-08'),
        profile('profile_old', 'Đã hết hạn', '2026-12-31'),
        profile('profile_later', 'Ngoài kỳ', '2027-01-09'),
      ],
    },
    inbox: { listUnhandled: async (_, { accountId }) => (accountId === 'account_2' ? unread : []) },
  };
  const result = await renderTodayPage(services, actor, workspace, now);
  expect(result).toContain('href="/workspaces/ws_test/accounts/account_1/drafts/draft_1"');
  expect(result).toContain('Cần duyệt &lt;script&gt;');
  expect(result).toContain('href="/workspaces/ws_test/accounts/account_2/drafts/draft_2"');
  expect(result).toContain('@profile_2 · Đăng thất bại · 20:00');
  expect(result).toContain('href="/workspaces/ws_test/accounts/account_2/inbox/reply_1"');
  expect(result).toContain('href="/workspaces/ws_test/profiles?profile=profile_now"');
  expect(result).toContain('Hết hạn hôm nay');
  expect(result).toContain('Ngày cuối kỳ');
  expect(result).not.toMatch(/Đã hết hạn|Ngoài kỳ/);
  expect(services.accounts.listAccounts).toHaveBeenCalledWith(actor, workspace.id);
  expect(result).toContain(
    '<li><a href="/workspaces/ws_test">@profile_2</a> <span class="muted">· Cần kết nối lại</span></li>'
  );
  expect(result).toContain(
    '<li><a href="/workspaces/ws_test">@profile_3</a> <span class="muted">· Hết hạn 01:00 8 thg 1, 2027</span></li>'
  );
  expect(result).not.toContain('@profile_4');

  accounts = accounts.map((account) => ({
    ...account,
    connectionStatus: 'connected',
    expiresAt: '2027-06-01T00:00:00Z',
  }));
  firstDraft = { ...firstDraft, status: 'approved', approval, revision: 2 };
  secondDraft = { ...secondDraft, revision: 4 };
  jobs = [{ ...firstJob, jobId: 'job_2', draftRevision: 4, status: 'pending' }, ...jobs];
  unread = [];
  const refreshed = await renderTodayPage(services, actor, workspace, now);
  expect(refreshed).not.toMatch(/draft_1|draft_2|reply_1/);
  expect(refreshed).toContain('Không có lỗi lịch đăng.');
  expect(refreshed).toContain('Không có kết nối cần chú ý.');
  expect(refreshed).not.toContain('Cần kết nối lại');
});

it('provides readable examples with links that point to the sample items', () => {
  const result = renderTodayDemo();
  expect(result).toContain('Dữ liệu mẫu');
  const links = [...result.matchAll(/href="#(sample-[a-z]+)"/g)].map((match) => match[1]);
  expect(links).toHaveLength(5);
  expect(links).toContain('sample-connection');
  for (const target of links) expect(result).toContain(`id="${target}"`);
});
