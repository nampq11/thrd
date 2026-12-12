import type { MarketingWorkspace } from '../types/marketing.js';
import type { MarketingAccounts, MarketingActor, MarketingConnectedAccount } from './accounts.js';
import type { DraftScope } from './draft-store.js';
import type { DraftService } from './drafts.js';
import { accountPath, draftPath, escapeHtml as e, workspacePath } from './page.js';
import type { ProfileService } from './profiles.js';
import type { ScheduledJob, SchedulerService } from './scheduler.js';

interface TodayServices {
  accounts: Pick<MarketingAccounts, 'listAccounts' | 'isOwner'>;
  drafts: Pick<DraftService, 'list'>;
  scheduler: Pick<SchedulerService, 'list'>;
  profiles: Pick<ProfileService, 'list'>;
  inbox: {
    listUnhandled(
      actor: MarketingActor,
      scope: DraftScope
    ): Promise<{ id: string; username?: string }[]>;
  };
}

interface TodayTask {
  href: string;
  label: string;
  detail: string;
}

const sections = {
  approvals: ['Bản nháp cần duyệt', 'Không có bản nháp cần duyệt.'],
  schedules: ['Lịch đăng cần chú ý', 'Không có lỗi lịch đăng.'],
  connections: ['Kết nối Threads cần chú ý', 'Không có kết nối cần chú ý.'],
  offers: ['Ưu đãi sắp hết hạn', 'Không có ưu đãi hết hạn trong 7 ngày tới.'],
  inbox: ['Phản hồi chưa xử lý', 'Không có phản hồi cần xử lý.'],
};

type TodayTasks = Record<keyof typeof sections, TodayTask[]>;

function renderTasks(tasks: TodayTasks): string {
  const cards = (Object.keys(sections) as (keyof TodayTasks)[])
    .map((key) => {
      const [title, empty] = sections[key];
      const items = tasks[key];
      const body = items.length
        ? `<ul>${items.map(({ href, label, detail }) => `<li><a href="${e(href)}">${e(label)}</a> <span class="muted">· ${e(detail)}</span></li>`).join('')}</ul>`
        : `<p class="muted">${e(empty)}</p>`;
      return `<section><h2>${e(title)}</h2>${body}</section>`;
    })
    .join('');
  return `<div class="task-grid">${cards}</div>`;
}

function workspaceDate(now: Date, timeZone: string): string {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    calendar: 'iso8601',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const { year, month, day } = Object.fromEntries(
    formatter.formatToParts(now).map(({ type, value }) => [type, value])
  );
  return `${year.padStart(4, '0')}-${month}-${day}`;
}

function expiryRange(now: Date, timeZone: string) {
  const today = workspaceDate(now, timeZone);
  const end = new Date(`${today}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 7);
  return { today, through: end.toISOString().slice(0, 10) };
}

function jobIssue(job: ScheduledJob): string | undefined {
  switch (job.status) {
    case 'reconnecting':
      return 'Cần kiểm tra kết nối Threads';
    case 'needs_review':
      return 'Cần kiểm tra kết quả trên Threads';
    case 'failed':
      return 'Đăng thất bại';
    case 'retrying':
      if (job.history.at(-1)?.reason !== 'container_processing') return 'Chờ thử lại';
  }
  return undefined;
}

const connectionWarning = 7 * 24 * 60 * 60 * 1000;

// connectionStatus already covers expired and revoked tokens. This adds the week before expiry,
// when a scheduled post, reply or inbox sync would start failing.
function connectionIssue(
  account: MarketingConnectedAccount,
  now: number,
  viewTime: Intl.DateTimeFormat
): string | undefined {
  if (account.connectionStatus !== 'connected') return 'Cần kết nối lại';
  const expiresAt = Date.parse(account.expiresAt);
  return expiresAt - now <= connectionWarning ? `Hết hạn ${viewTime.format(expiresAt)}` : undefined;
}

export async function renderTodayPage(
  services: TodayServices,
  actor: MarketingActor,
  workspace: MarketingWorkspace,
  now = new Date()
): Promise<string> {
  const { id: workspaceId, name, timeZone } = workspace;
  const base = workspacePath(workspaceId);
  const accounts = await services.accounts.listAccounts(actor, workspaceId);
  const viewTime = new Intl.DateTimeFormat('vi-VN', {
    timeZone,
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const { today, through } = expiryRange(now, timeZone);
  const offerDate = new Intl.DateTimeFormat('vi-VN', { timeZone: 'UTC', dateStyle: 'medium' });
  // Only the owner can reconnect, from the workspace page.
  const connections = accounts.flatMap((account) => {
    const issue = connectionIssue(account, now.getTime(), viewTime);
    return issue ? [{ href: base, label: `@${account.username}`, detail: issue }] : [];
  });
  const [accountTasks, offers] = await Promise.all([
    Promise.all(
      accounts.map(async ({ accountId, username }) => {
        const scope = { workspaceId, accountId };
        const account = accountPath(workspaceId, accountId);
        const [result, jobs, unread] = await Promise.all([
          services.drafts.list(actor.actorId, scope),
          services.scheduler.list(actor.actorId, scope),
          services.inbox.listUnhandled(actor, scope),
        ]);
        const jobsByRevision = new Map(
          jobs.map((job) => [`${job.draftId}:${job.draftRevision}`, job])
        );
        const approvals: TodayTask[] = [];
        const schedules: TodayTask[] = [];
        for (const draft of result.ok ? result.drafts : []) {
          const href = draftPath(account, draft.draftId);
          const label = draft.content.objective;
          if (draft.status === 'draft') {
            approvals.push({ href, label, detail: `@${username}` });
          }
          const job = jobsByRevision.get(`${draft.draftId}:${draft.revision}`);
          if (draft.status === 'scheduled' && job) {
            const issue = jobIssue(job);
            if (issue) {
              schedules.push({
                href,
                label,
                detail: `@${username} · ${issue} · ${viewTime.format(new Date(job.publishAt))}`,
              });
            }
          }
        }
        return {
          approvals,
          schedules,
          inbox: unread.map(({ id, username: sender }) => ({
            href: `${account}/inbox/${encodeURIComponent(id)}`,
            label: sender ? `Phản hồi từ @${sender}` : 'Mở phản hồi',
            detail: `@${username}`,
          })),
        };
      })
    ),
    (async () => {
      if (!(await services.accounts.isOwner(actor, workspaceId))) return [];
      const profiles = await services.profiles.list(workspaceId);
      return profiles
        .flatMap(({ profileId, content }) => {
          const expiresOn = content.offer?.expiresOn;
          return expiresOn && expiresOn >= today && expiresOn <= through
            ? [{ profileId, name: content.name, expiresOn }]
            : [];
        })
        .sort((a, b) => a.expiresOn.localeCompare(b.expiresOn))
        .map(({ profileId, name, expiresOn }) => ({
          href: `${base}/profiles?profile=${encodeURIComponent(profileId)}`,
          label: name,
          detail:
            expiresOn === today
              ? 'Hết hạn hôm nay'
              : `Hết hạn ${offerDate.format(new Date(`${expiresOn}T00:00:00Z`))}`,
        }));
    })(),
  ]);
  return `<nav><a href="${e(base)}">${e(name)}</a></nav><p class="muted">${e(viewTime.format(now))} · ${e(timeZone)}</p>${renderTasks(
    {
      approvals: accountTasks.flatMap((account) => account.approvals),
      schedules: accountTasks.flatMap((account) => account.schedules),
      connections,
      offers,
      inbox: accountTasks.flatMap((account) => account.inbox),
    }
  )}`;
}

export function renderTodayDemo(): string {
  return `<nav><a href="/">Đăng nhập</a><a href="/setup">Tạo không gian làm việc</a></nav>
    <p>Dữ liệu mẫu của Betterwithan · Múi giờ Asia/Ho_Chi_Minh</p>${renderTasks({
      approvals: [
        {
          href: '#sample-draft',
          label: 'Giới thiệu cách bắt đầu trò chuyện',
          detail: '@betterwithan',
        },
      ],
      schedules: [
        {
          href: '#sample-schedule',
          label: 'Chia sẻ về khóa riêng tư',
          detail: '@betterwithan · Cần kết nối lại',
        },
      ],
      connections: [
        { href: '#sample-connection', label: '@betterwithan', detail: 'Cần kết nối lại' },
      ],
      offers: [{ href: '#sample-offer', label: 'Betterwithan', detail: 'Hết hạn hôm nay' }],
      inbox: [{ href: '#sample-reply', label: 'Phản hồi từ @minhthu', detail: '@betterwithan' }],
    })}
    <article id="sample-connection"><h2>@betterwithan</h2><p>Quyền truy cập Threads đã hết hạn hoặc bị thu hồi.</p><p>Chủ workspace chọn <strong>Kết nối lại</strong> trong không gian làm việc. Lịch đăng của tài khoản chờ đến khi kết nối xong.</p></article>
    <article id="sample-draft"><h2>Giới thiệu cách bắt đầu trò chuyện</h2><p>@betterwithan · Bản nháp phiên bản 2</p><p>Bắt đầu bằng điều bạn muốn kể hôm nay. Bạn có thể nhắn với An ngay.</p></article>
    <article id="sample-schedule"><h2>Chia sẻ về khóa riêng tư</h2><p>@betterwithan · Lịch đăng 20:00, giờ Việt Nam</p><p>Kết nối lại tài khoản Threads để lịch tiếp tục chạy.</p></article>
    <article id="sample-offer"><h2>Ưu đãi Betterwithan</h2><p>Buổi giới thiệu về An miễn phí · Hết hạn hôm nay</p></article>
    <article id="sample-reply"><h2>Phản hồi từ @minhthu</h2><p>Gửi tới @betterwithan</p><blockquote>Mình có cần tài khoản để nhắn lần đầu không?</blockquote></article>`;
}
