import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { ZodError } from 'zod';
import {
  MarketingAccountPermissionSchema,
  type MarketingDraft,
  type MarketingError,
  type MarketingWorkspace,
} from '../types/marketing.js';
import { MarketingAccessError, type MarketingActor, type MarketingPermission } from './accounts.js';
import type { MarketingApp } from './app.js';
import { replaceLandingLinks } from './attribution-link.js';
import { AttributionConfigError } from './attribution.js';
import type { DraftLocation } from './draft-store.js';
import { draftCollection, draftForReview, draftLabels, jobLabels } from './draft-page-data.js';
import { parseDraftForm, renderDraftForm, renderDraftPreview } from './draft-view.js';
import { experimentPage } from './experiments-web.js';
import {
  bearer,
  byCode,
  check,
  csrfToken,
  formBody,
  HttpError,
  jsonBody,
  readSession,
  redirect,
  respond,
  setSession,
} from './http.js';
import { handleInboxPage } from './inbox-web.js';
import type { PostPublication } from './publication-report.js';
import {
  accountPath,
  chevron,
  draftPath,
  escapeHtml as e,
  field,
  hidden,
  page,
  postForm,
  workspacePath,
} from './page.js';
import { parseProfileForm, renderProfileForm, renderProfileStartForm } from './profile-form.js';
import { ProfileError, reviewProfile } from './profiles.js';
import { resolveLocalPublishAt, type JobReason } from './scheduler.js';
import { renderTodayDemo, renderTodayPage } from './today.js';

function sendJson(
  res: ServerResponse,
  data: { ok: true } | { ok: false; error: { code: MarketingError['code']; message: string } }
): void {
  respond(res, data.ok ? 200 : byCode[data.error.code], 'application/json', JSON.stringify(data));
}

function html(res: ServerResponse, title: string, body: string, csrf?: string): void {
  // no-referrer nulls Origin on browser form posts, which formBody rejects.
  respond(res, 200, 'text/html', page(title, body, csrf), 'same-origin');
}

const permissionLabels: Record<MarketingPermission, string> = {
  'draft.read': 'Đọc bản nháp',
  'draft.create': 'Tạo bản nháp',
  'draft.edit': 'Sửa bản nháp',
  'draft.approve': 'Duyệt bản nháp',
  'draft.schedule': 'Hẹn và hủy lịch',
  'post.publish': 'Xuất bản (worker)',
  'post.reply': 'Trả lời bài viết',
  'report.read': 'Đọc báo cáo',
};
const reasonLabels: Record<JobReason, string> = {
  draft_changed: 'Bản nháp đã thay đổi',
  credentials_unavailable: 'Cần kết nối lại tài khoản',
  quota_reached: 'Hết hạn mức đăng',
  container_processing: 'Threads đang xử lý tệp',
  container_unavailable: 'Tệp không dùng được',
  confirmed_unpublished: 'Đã xác nhận chưa đăng',
  published_id_unknown: 'Chưa biết ID bài đã đăng',
  unexpected_published_container: 'Threads báo bài đã đăng sẵn',
  publish_outcome_unknown: 'Chưa rõ kết quả đăng',
  publication_id_mismatch: 'ID bài không khớp',
  missing_container_id: 'Thiếu ID bài chờ đăng',
  invalid_content: 'Nội dung không hợp lệ',
  unavailable: 'Threads không phản hồi',
  manually_confirmed_publication: 'Chủ workspace xác nhận đã đăng',
  manually_confirmed_unpublished: 'Chủ workspace xác nhận chưa đăng',
};
const defaultGrants: MarketingPermission[] = ['draft.read', 'draft.create', 'draft.edit'];

function draftBadge(status: MarketingDraft['status'], needsReview: boolean): string {
  if (needsReview) return `<span class="badge badge-warning">${jobLabels.needs_review}</span>`;
  return `<span class="badge${status === 'published' ? ' badge-success' : ''}">${draftLabels[status]}</span>`;
}

function permissionFields(grants: MarketingPermission[]): string {
  return `<fieldset><legend>Quyền trên tài khoản này</legend>${MarketingAccountPermissionSchema.options
    .map(
      (permission) =>
        `<label><span><input type="checkbox" name="permission" value="${permission}"${grants.includes(permission) ? ' checked' : ''}> ${permissionLabels[permission]}</span></label>`
    )
    .join('')}</fieldset>`;
}

function readPermissions(form: URLSearchParams): MarketingPermission[] {
  return form.getAll('permission').map((value) => MarketingAccountPermissionSchema.parse(value));
}

function assistantSettings(origin: string): string {
  return `<p>Để dùng lại khóa khi mở phiên mới, thêm mục <code>marketing</code> vào <code>~/.thrd/settings.json</code> trên máy chạy CLI hoặc MCP. Giữ nguyên các mục khác và thay <code>YOUR_ASSISTANT_TOKEN</code> bằng khóa trợ lý.</p>
    <pre>{
  "marketing": {
    "url": "${e(origin)}",
    "token": "YOUR_ASSISTANT_TOKEN"
  }
}</pre>
    <p>Giới hạn quyền truy cập tệp cho riêng bạn (<code>chmod 600 ~/.thrd/settings.json</code> trên Linux và macOS). Không đưa tệp vào Git.</p>
    <p>Hoặc đặt <code>THRD_MARKETING_URL</code> thành <code>${e(origin)}</code> và <code>THRD_MARKETING_TOKEN</code> bằng khóa trợ lý. Hai biến này được ưu tiên hơn tệp. Nếu chỉ đặt một biến, thrd sẽ báo lỗi.</p>`;
}

function itemList(items: string[], fallback: string): string {
  return items.length
    ? `<ul>${items.map((item) => `<li>${item}</li>`).join('')}</ul>`
    : `<p>${e(fallback)}</p>`;
}

interface WebContext {
  app: MarketingApp;
  actor: MarketingActor;
  res: ServerResponse;
  origin: string;
  csrf: string;
  workspace: MarketingWorkspace;
  form?: URLSearchParams;
  query: URLSearchParams;
}

async function workspacePage(ctx: WebContext, route: string | undefined): Promise<void> {
  const { app, actor, res, origin, csrf, workspace, form, query } = ctx;
  const { id: workspaceId } = workspace;
  const base = workspacePath(workspaceId);
  const owner = await app.accounts.isOwner(actor, workspaceId);
  if (route === 'today') {
    if (form) throw new HttpError(405, 'Mở mục công việc để thực hiện thay đổi.');
    html(res, 'Hôm nay', await renderTodayPage(app, actor, workspace), csrf);
    return;
  }
  const accounts = await app.accounts.listAccounts(actor, workspaceId);
  if (route === 'connect') {
    if (!form) throw new HttpError(405, 'Hãy bắt đầu kết nối từ trang không gian làm việc.');
    const url = await app.accounts.beginConnection(
      actor,
      workspaceId,
      form.get('accountId') || undefined
    );
    // A link can leave the site without relaxing CSP for form submissions.
    html(res, 'Kết nối Threads', `<p>${safeLink(url, 'Tiếp tục đến Threads')}</p>`, csrf);
    return;
  }
  if (route === 'profiles') {
    if (!owner) throw new HttpError(403, 'Chỉ chủ không gian làm việc có thể sửa hồ sơ.');
    const path = `${base}/profiles`;
    if (form) {
      const input = parseProfileForm(form);
      const saved = await app.profiles.confirm(workspaceId, actor.actorId, input);
      const location = input.profileId
        ? `${path}?profile=${encodeURIComponent(saved.profileId)}`
        : path;
      redirect(res, location);
      return;
    }
    const profiles = await app.profiles.list(workspaceId);
    const profileId = query.get('profile');
    const profile = profileId ? await app.profiles.get(workspaceId, profileId) : undefined;
    if (profileId && !profile) throw new HttpError(404, 'Không tìm thấy hồ sơ.');
    const values = profile?.content ?? reviewProfile(query.get('sourceUrl') ?? undefined);
    const notes = profile?.writingNotes?.map(
      (note) =>
        `<time datetime="${e(note.weekStart)}">Tuần ${e(note.weekStart)}</time><p class="post-text">${e(note.text)}</p>`
    );
    const writingNotes = notes?.length
      ? `<section><h2>Ghi chú cách viết</h2>${itemList(notes, '')}</section>`
      : '';
    let affectedDrafts = '';
    if (profile && profile.version > 1) {
      const accountDrafts = await Promise.all(
        accounts.map(async ({ accountId, username }) => {
          const { drafts } = check(
            await app.drafts.list(actor.actorId, { workspaceId, accountId })
          );
          const account = accountPath(workspaceId, accountId);
          return drafts.flatMap((draft) => {
            const reference = draft.profile;
            if (
              draft.status === 'published' ||
              reference?.profileId !== profile.profileId ||
              reference.profileVersion >= profile.version
            )
              return [];
            const link = `<a href="${draftPath(account, draft.draftId)}">${e(draft.content.objective)}</a>`;
            return [
              `${link} · @${e(username)} · ${draftLabels[draft.status]} · Hồ sơ phiên bản ${reference.profileVersion}`,
            ];
          });
        })
      );
      const affected = accountDrafts.flat();
      if (affected.length)
        affectedDrafts = `<section><h2>Bài viết dùng phiên bản hồ sơ cũ</h2>${itemList(affected, '')}</section>`;
    }
    html(
      res,
      'Hồ sơ sản phẩm',
      `<nav><a href="${base}">${e(workspace.name)}</a></nav>${itemList(
        profiles.map(
          (item) =>
            `<a href="${path}?profile=${encodeURIComponent(item.profileId)}">${e(item.content.name)}</a> · Phiên bản ${item.version}`
        ),
        'Chưa có hồ sơ đã xác nhận.'
      )}${affectedDrafts}${renderProfileStartForm(path)}${renderProfileForm({ action: path, csrf, values, profile })}${writingNotes}`,
      csrf
    );
    return;
  }
  if (route === 'assistant') {
    if (!owner) throw new HttpError(403, 'Chỉ chủ không gian làm việc có thể quản lý trợ lý.');
    const action = `${base}/assistant`;
    if (form) {
      const agentId = form.get('agentId') ?? '';
      switch (form.get('intent')) {
        case 'create': {
          const accountId = form.get('accountId') ?? '';
          const agent = await app.accounts.createAgent(
            actor,
            workspaceId,
            accountId,
            form.get('name') ?? '',
            readPermissions(form)
          );
          html(
            res,
            'Kết nối trợ lý',
            `<p>Lưu khóa này. Trang chỉ hiển thị khóa một lần.</p>
             <pre>${e(agent.credential)}</pre>
             <p>Khóa tự chọn workspace và tài khoản Threads đã cấp quyền.</p>
             <h2>Cấu hình CLI và MCP</h2>
             ${assistantSettings(origin)}
             <h2>MCP</h2>
             <p>Chạy <code>thrd marketing mcp</code> rồi gọi <code>marketing_workspace_status</code> không cần tham số.</p>
             <h2>Agent Skill + CLI</h2>
             <p>Kiểm tra tài khoản và quyền:</p>
             <pre>thrd marketing workspace.status --json</pre>
             <p><a href="${action}">Quản lý trợ lý</a></p>`,
            csrf
          );
          return;
        }
        case 'grants':
          await app.accounts.setAgentPermissions(
            actor,
            workspaceId,
            agentId,
            readPermissions(form)
          );
          break;
        case 'revoke':
          await app.accounts.revokeAgent(actor, workspaceId, agentId);
          break;
        default:
          throw new HttpError(400, 'Thao tác trợ lý không hợp lệ.');
      }
      redirect(res, action);
      return;
    }
    const agents = await app.accounts.listAgents(actor, workspaceId);
    const options = accounts
      .map((account) => `<option value="${e(account.accountId)}">@${e(account.username)}</option>`)
      .join('');
    const newAgent = options
      ? postForm(
          action,
          csrf,
          `${field('Tên trợ lý', 'name')}<label>Tài khoản Threads<select name="accountId">${options}</select></label>${permissionFields(defaultGrants)}<button name="intent" value="create">Tạo khóa cho trợ lý</button>`
        )
      : '<p>Kết nối tài khoản Threads để cấp khóa cho trợ lý.</p>';
    html(
      res,
      'Kết nối trợ lý',
      `<nav><a href="${base}">${e(workspace.name)}</a></nav><p>Chọn MCP hoặc cài skill Threads và dùng CLI. Hai cách dùng cùng khóa, không gian làm việc và quyền trên tài khoản đã chọn.</p>
       <details><summary>Cấu hình CLI và MCP với khóa đã có</summary>${assistantSettings(origin)}</details>
       ${newAgent}${agents.map((agent) => `<article><h2>${e(agent.name)}</h2><p>@${e(accounts.find((account) => account.accountId === agent.accountId)?.username ?? '')}</p>${postForm(action, csrf, `${hidden('agentId', agent.actorId)}${permissionFields(agent.permissions)}<button name="intent" value="grants">Lưu quyền</button><button class="secondary" name="intent" value="revoke">Thu hồi khóa</button>`)}</article>`).join('')}`,
      csrf
    );
    return;
  }
  if (route === 'attribution') {
    if (!owner) throw new HttpError(403, 'Chỉ chủ không gian làm việc có thể cấu hình đo lường.');
    const action = `${base}/attribution`;
    if (form) {
      if (form.get('intent') === 'disconnect') {
        await app.attribution.disconnect(workspaceId);
        redirect(res, action);
      } else {
        const value = await app.attribution.configure(workspaceId, {
          landingOrigin: form.get('landingOrigin') ?? '',
          appOrigin: form.get('appOrigin') ?? '',
        });
        html(
          res,
          'Khóa gửi sự kiện',
          `<p>Lưu khóa này vào cấu hình máy chủ Betterwithan. Trang chỉ hiển thị khóa một lần.</p><pre>${e(value.ingestToken)}</pre><p>Địa chỉ nhận sự kiện <code>${e(origin)}/api/marketing/attribution/events</code></p><p><a href="${action}">Quay lại cấu hình</a></p>`,
          csrf
        );
      }
      return;
    }
    const connection = await app.attribution.connection(workspaceId);
    html(
      res,
      'Đo lượt bắt đầu trò chuyện',
      `<nav><a href="${base}">${e(workspace.name)}</a></nav><p>${connection?.status === 'connected' ? 'Đã kết nối' : 'Chưa kết nối'}</p>${postForm(action, csrf, `${field('Origin trang đích', 'landingOrigin', 'url', connection?.landingOrigin ?? 'https://betterwithan.com')}${field('Origin ứng dụng', 'appOrigin', 'url', connection?.appOrigin ?? 'https://app.betterwithan.com')}<button>${connection ? 'Tạo khóa mới' : 'Tạo khóa gửi sự kiện'}</button>`)}${connection ? postForm(action, csrf, '<button class="secondary" name="intent" value="disconnect">Ngắt kết nối</button>') : ''}`,
      csrf
    );
    return;
  }
  if (route) throw new HttpError(404, 'Không tìm thấy trang.');
  if (form) {
    check(
      await app.drafts.createCampaign(actor.actorId, { workspaceId, name: form.get('name') ?? '' })
    );
    redirect(res, base);
    return;
  }
  const campaigns = check(await app.drafts.listCampaigns(actor.actorId, { workspaceId })).campaigns;
  const connect =
    owner && app.oauthConfigured
      ? postForm(`${base}/connect`, csrf, '<button>Kết nối Threads</button>')
      : '';
  const accountRows = accounts.map((account) => {
    const url = accountPath(workspaceId, account.accountId);
    const connected = account.connectionStatus === 'connected';
    const reconnect =
      owner && app.oauthConfigured
        ? postForm(
            `${base}/connect`,
            csrf,
            `${hidden('accountId', account.accountId)}<button class="secondary">Kết nối lại</button>`
          )
        : '';
    return `<li><div class="item-row"><h3>@${e(account.username)}</h3><span class="badge ${connected ? 'badge-success' : 'badge-warning'}">${connected ? 'Đã kết nối' : 'Cần kết nối lại'}</span></div>
      <nav class="quick-links" aria-label="Tài khoản @${e(account.username)}">${accountLinks(url)}</nav>${reconnect}</li>`;
  });
  const campaignRows = campaigns.map(
    (campaign) =>
      `<li class="item-row"><span>${e(campaign.name)}</span><small><code>${e(campaign.campaignCode)}</code></small></li>`
  );
  html(
    res,
    workspace.name,
    `<p class="muted">Múi giờ ${e(workspace.timeZone)}</p>
      <nav class="page-nav" aria-label="Không gian làm việc"><a href="${base}" aria-current="page">Tổng quan</a><a href="${base}/today">Hôm nay</a>${owner ? `<a href="${base}/profiles">Hồ sơ sản phẩm</a><a href="${base}/assistant">Kết nối trợ lý</a><a href="${base}/attribution">Đo lường</a>` : ''}</nav>
      <div class="split-layout">
        <section><h2>Tài khoản Threads</h2>${accountRows.length ? `<ul class="item-list">${accountRows.join('')}</ul>` : '<p class="muted">Chưa có tài khoản Threads.</p>'}${connect}${owner && !app.oauthConfigured ? '<p>Cấu hình ứng dụng Meta trên máy chủ để kết nối Threads.</p>' : ''}</section>
        <section><h2>Chiến dịch</h2>${campaignRows.length ? `<ul class="item-list">${campaignRows.join('')}</ul>` : '<p class="muted">Chưa có chiến dịch.</p>'}${owner ? postForm(base, csrf, `${field('Tên chiến dịch', 'name')}<button>Tạo chiến dịch</button>`) : ''}</section>
      </div>`,
    csrf
  );
}

function accountLinks(base: string, current?: string, detail = false): string {
  const links = {
    drafts: 'Bản nháp',
    inbox: 'Hộp thư',
    report: 'Báo cáo',
    experiments: 'Thử nghiệm',
  };
  return Object.entries(links)
    .map(
      ([route, label]) =>
        `<a href="${base}/${route}"${current === route ? ` aria-current="${detail ? 'location' : 'page'}"` : ''}>${label}</a>`
    )
    .join('');
}

async function accountPage(
  ctx: WebContext,
  accountId: string,
  route: string,
  draftId?: string
): Promise<void> {
  const { app, actor, res, csrf, workspace, form, query } = ctx;
  const workspaceId = workspace.id;
  const scope = { workspaceId, accountId };
  const base = accountPath(workspaceId, accountId);
  const accounts = await app.accounts.listAccounts(actor, workspaceId);
  const account = accounts.find((entry) => entry.accountId === accountId);
  if (!account) throw new HttpError(404, 'Không tìm thấy tài khoản Threads.');
  const workspaceUrl = workspacePath(workspaceId);
  const nav = `<nav class="page-nav" aria-label="Tài khoản @${e(account.username)}"><a href="${workspaceUrl}">${e(workspace.name)}</a><a href="${workspaceUrl}/today">Hôm nay</a>${accountLinks(base, route, Boolean(draftId))}</nav>`;
  if (route === 'inbox') {
    const result = await handleInboxPage({
      inbox: app.inbox,
      actor,
      scope,
      username: account.username,
      nav,
      csrf,
      form,
      query,
      timeZone: workspace.timeZone,
      itemId: draftId,
    });
    if ('redirect' in result) redirect(res, result.redirect);
    else html(res, result.title, result.body, csrf);
    return;
  }
  if (route === 'experiments' && !draftId) {
    if (!(await app.accounts.authorize(actor, workspaceId, accountId, 'report.read'))) {
      throw new HttpError(403, 'Bạn không có quyền xem báo cáo cho tài khoản này.');
    }
    const result = await experimentPage(app.experiments, {
      actor,
      workspace,
      accountId,
      base,
      csrf,
      form,
      query,
      owner: await app.accounts.isOwner(actor, workspaceId),
    });
    if ('redirect' in result) redirect(res, result.redirect);
    else html(res, result.title, `${nav}${result.body}`, csrf);
    return;
  }
  if (route === 'report' && !draftId && !form) {
    const { report } = check(await app.readReport(actor, scope));
    const count = (value: number | null) =>
      value === null
        ? '—'
        : e(new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 }).format(value));
    const rows = report.posts.map(
      (row) =>
        `<tr><td><a href="${draftPath(base, row.draftId)}">${e(row.postCode)}</a></td><td>${count(row.arrivals)}</td><td>${count(row.openAppClicks)}</td><td>${count(row.firstMessages)}</td><td>${count(row.firstMessagesPer100Arrivals)}</td>${publicationCells(row.publication)}</tr>`
    );
    const { due, onTime, withinMinutes } = report.publishing;
    html(
      res,
      'Kết quả theo bài',
      `${nav}<p>${report.status === 'connected' ? 'Đã kết nối' : 'Chưa kết nối đo lường'}</p><p>${due ? `Đăng đúng giờ: ${onTime}/${due} bài đến hạn (trong vòng ${withinMinutes} phút sau giờ hẹn).` : 'Chưa có bài đến hạn để tính tỷ lệ đăng đúng giờ.'}</p>${rows.length ? `<div class="table"><table><thead><tr><th>Mã bài</th><th>Phiên đến</th><th>Lượt mở ứng dụng</th><th>Lần gửi tin đầu</th><th>Lần gửi đầu / 100 phiên đến</th><th>Giờ hẹn</th><th>Giờ đăng</th><th>Đúng giờ</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>` : '<p>Chưa có bài trong báo cáo.</p>'}`,
      csrf
    );
    return;
  }
  if (route !== 'drafts') throw new HttpError(404, 'Không tìm thấy trang.');
  const path = `${base}/drafts`;
  const action = draftId ? draftPath(base, draftId) : path;
  if (form) {
    const intent = form.get('intent');
    const idempotencyKey = form.get('idempotencyKey') ?? '';
    if (!draftId && intent === 'create') {
      const result = check(
        await app.drafts.mutate(actor.actorId, {
          ...scope,
          operation: 'draft.create',
          idempotencyKey,
          campaignId: form.get('campaignId') ?? '',
          ...parseDraftForm(form),
        })
      );
      redirect(res, draftPath(base, result.draft.draftId));
      return;
    }
    if (!draftId) throw new HttpError(400, 'Cần chọn bản nháp.');
    const update = {
      ...scope,
      draftId,
      idempotencyKey,
      expectedRevision: Number(form.get('expectedRevision')),
    };
    switch (intent) {
      case 'edit':
        check(
          await app.drafts.mutate(actor.actorId, {
            ...update,
            operation: 'draft.edit',
            ...parseDraftForm(form),
          })
        );
        break;
      case 'approve':
        check(await app.drafts.mutate(actor.actorId, { ...update, operation: 'draft.approve' }));
        break;
      case 'schedule': {
        let publishAt: string;
        try {
          publishAt = resolveLocalPublishAt(form.get('publishAt') ?? '', workspace.timeZone);
        } catch {
          throw new HttpError(
            400,
            'Chọn giờ địa phương hợp lệ và không trùng thời điểm đổi giờ mùa hè.'
          );
        }
        check(
          await app.scheduler.mutate(actor.actorId, {
            ...update,
            operation: 'draft.schedule',
            schedule: { publishAt, timeZone: workspace.timeZone },
          })
        );
        break;
      }
      case 'cancel':
        check(
          await app.scheduler.mutate(actor.actorId, {
            ...update,
            operation: 'draft.cancelSchedule',
          })
        );
        break;
      case 'confirm-published':
        check(
          await app.resolvePublication(actor, update, { postId: (form.get('postId') ?? '').trim() })
        );
        break;
      case 'confirm-unpublished':
        if (form.get('checkedThreads') !== 'yes') {
          throw new HttpError(400, 'Xác nhận đã kiểm tra tài khoản Threads trước khi đóng lịch.');
        }
        check(await app.resolvePublication(actor, update, { confirmedUnpublished: true }));
        break;
      case 'track': {
        const { draft } = check(await app.drafts.get(actor.actorId, { ...scope, draftId }));
        const linkUrl = await app.attribution.trackingUrl(workspaceId, accountId, draftId);
        if (!linkUrl)
          throw new HttpError(400, 'Cần URL trang đích đã cấu hình để gắn mã theo dõi.');
        check(
          await app.drafts.mutate(actor.actorId, {
            ...update,
            operation: 'draft.edit',
            profile: draft.profile,
            content: {
              ...draft.content,
              linkUrl,
              text: replaceLandingLinks(draft.content.text, linkUrl, draft),
            },
          })
        );
        break;
      }
      default:
        throw new HttpError(400, 'Thao tác bản nháp không hợp lệ.');
    }
    redirect(res, action);
    return;
  }
  if (!draftId) {
    const [{ drafts, profiles }, { campaigns }] = await Promise.all([
      draftCollection(app, actor, scope),
      app.drafts.listCampaigns(actor.actorId, { workspaceId }).then(check),
    ]);
    const rows = drafts.map(
      ({ draft, needsReview, outdated }) =>
        `<li class="linked-row"><a class="list-link" href="${draftPath(base, draft.draftId)}"><span class="row-title">${e(draft.content.objective)}</span>${draftBadge(draft.status, needsReview)}${chevron}</a>${outdated ? '<small>Hồ sơ đã có phiên bản mới</small>' : ''}</li>`
    );
    html(
      res,
      `Bản nháp của @${account.username}`,
      `${nav}<div class="split-layout draft-layout">
        <section><div class="panel-heading"><h2>Bài viết</h2>${campaigns.length ? '<a class="button-link" href="#soan-ban-nhap">Soạn bản nháp</a>' : ''}</div>${rows.length ? `<ul class="item-list">${rows.join('')}</ul>` : '<p class="muted">Chưa có bản nháp.</p>'}</section>
        <section id="soan-ban-nhap" tabindex="-1"><h2>Soạn bản nháp</h2>${campaigns.length ? renderDraftForm({ action, csrf, campaigns, profiles }) : `<p><a href="${workspaceUrl}">Tạo chiến dịch</a> để bắt đầu soạn.</p>`}</section>
      </div>`,
      csrf
    );
    return;
  }
  const {
    draft,
    jobs,
    needsReview,
    reviewResolution,
    tracking,
    outdated,
    editProfiles,
    canApprove,
    canSchedule,
  } = await draftForReview(app, actor, scope, draftId);
  const requestFields = () =>
    `${hidden('expectedRevision', draft.revision)}${hidden('idempotencyKey', randomUUID())}`;
  const controls = [];
  if (canApprove) {
    controls.push(
      postForm(
        action,
        csrf,
        `${requestFields()}<button name="intent" value="approve">Duyệt phiên bản ${draft.revision}</button>`
      )
    );
  }
  if (canSchedule) {
    controls.push(
      postForm(
        action,
        csrf,
        `${requestFields()}${field(`Giờ đăng (${workspace.timeZone})`, 'publishAt', 'datetime-local')}<button name="intent" value="schedule">${draft.status === 'scheduled' ? 'Đổi giờ đăng' : 'Hẹn giờ'}</button>`
      )
    );
    if (draft.status === 'scheduled')
      controls.push(
        postForm(
          action,
          csrf,
          `${requestFields()}<button class="secondary" name="intent" value="cancel">Hủy lịch</button>`
        )
      );
  }
  if (reviewResolution) {
    controls.push(
      postForm(
        action,
        csrf,
        `${requestFields()}${field('Liên kết hoặc ID bài đã đăng trên Threads', 'postId', 'text', reviewResolution.threadsPostId ?? '')}<button name="intent" value="confirm-published">Xác nhận đã đăng</button>`
      )
    );
    if (reviewResolution.canConfirmUnpublished) {
      controls.push(
        postForm(
          action,
          csrf,
          `${requestFields()}<label><span><input type="checkbox" name="checkedThreads" value="yes" required> Tôi đã kiểm tra tài khoản Threads và xác nhận bài chưa đăng.</span></label><button class="secondary" name="intent" value="confirm-unpublished">Đóng lịch để hẹn lại</button>`
        )
      );
    }
  }
  const metadata = draftMetadata(draft);
  const trackingBlock = tracking
    ? `<p>Mã theo dõi <code>${e(tracking.url)}</code></p>${tracking.canApply ? postForm(action, csrf, `${requestFields()}<button class="secondary" name="intent" value="track">Dùng URL theo dõi</button>`) : ''}`
    : '';
  const history = jobs.length
    ? `<section><h2>Lịch sử xuất bản</h2>${itemList(
        jobs.map(
          (job) =>
            `${e(formatLocalTime(job.publishAt, job.timeZone))} · ${jobLabels[job.status]}${job.status === 'reconnecting' ? ` · <a href="${workspaceUrl}">Kết nối lại tài khoản</a>` : ''}`
        ),
        ''
      )}</section>`
    : '';
  const edit = editProfiles
    ? `<section><h2>Sửa bản nháp</h2>${renderDraftForm({ action, csrf, profiles: editProfiles, draft })}</section>`
    : '';
  html(
    res,
    draft.content.objective,
    `${nav}<div class="split-layout draft-layout">
      ${renderDraftPreview(draft, account.username)}
      <div class="admin-stack">
        <section><div class="panel-heading"><h2>Xuất bản</h2>${draftBadge(draft.status, needsReview)}</div>
          ${outdated ? '<p class="notice">Hồ sơ sản phẩm đã có phiên bản mới. Kiểm tra nội dung trước khi đăng.</p>' : ''}
          ${metadata}${trackingBlock}${controls.join('')}
        </section>
        ${edit}${history}
      </div>
    </div>`,
    csrf
  );
}

function publicationCells(publication: PostPublication | null): string {
  if (!publication) return '<td>—</td><td>—</td><td>—</td>';
  const { scheduledAt, timeZone } = publication;
  const scheduled = `<td>${e(formatLocalTime(scheduledAt, timeZone))}</td>`;
  if (publication.publishedAt === null) {
    // Until Threads confirms the post, this cell says where the schedule stands.
    const state = [
      jobLabels[publication.status],
      publication.reason && reasonLabels[publication.reason],
    ]
      .filter(Boolean)
      .join(' · ');
    return `${scheduled}<td>${e(state)}</td><td>—</td>`;
  }
  const { publishedAt, onTime } = publication;
  const lateMinutes = Math.ceil((Date.parse(publishedAt) - Date.parse(scheduledAt)) / 60_000);
  const result = onTime ? 'Đúng giờ' : `Trễ ${lateMinutes} phút`;
  return `${scheduled}<td>${e(formatLocalTime(publishedAt, timeZone))}</td><td>${result}</td>`;
}

function safeLink(url: string, title: string): string {
  if (!/^https?:\/\//iu.test(url)) return e(title);
  return `<a href="${e(url)}" rel="noreferrer">${e(title)}</a>`;
}

function formatLocalTime(timestamp: string, timeZone: string) {
  return new Intl.DateTimeFormat('vi-VN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone,
  }).format(new Date(timestamp));
}

function draftMetadata(draft: MarketingDraft): string {
  const schedule =
    draft.status === 'scheduled' || draft.status === 'published'
      ? `<p>Giờ đăng ${e(formatLocalTime(draft.schedule.publishAt, draft.schedule.timeZone))} (${e(draft.schedule.timeZone)})</p>`
      : '';
  const publication =
    draft.status === 'published'
      ? `<p>${safeLink(draft.publication.permalink, `Xem bài trên Threads (${draft.publication.threadsPostId})`)}</p>`
      : '';
  return `${schedule}${publication}`;
}

type OperationResult = Awaited<ReturnType<MarketingApp['execute']>>;
type DraftResult = Extract<OperationResult, { ok: true; draft: MarketingDraft }>;
type DraftListResult = Extract<OperationResult, { ok: true; drafts: MarketingDraft[] }>;
type OperationResponse =
  | Exclude<OperationResult, DraftResult | DraftListResult>
  | (DraftResult & { editUrl: string })
  | (DraftListResult & { editUrls: Record<string, string> });

function draftPageUrl(origin: string, draft: DraftLocation): string {
  return origin + draftPath(accountPath(draft.workspaceId, draft.accountId), draft.draftId);
}

// Only the server knows its public origin and page routes, so agent responses get the web link
// here instead of in the app. Computing it per response keeps a replayed idempotent result from
// carrying an origin that was stored with the mutation.
function withEditUrls(origin: string, result: OperationResult): OperationResponse {
  if (!result.ok) return result;
  if ('draft' in result) return { ...result, editUrl: draftPageUrl(origin, result.draft) };
  if ('drafts' in result)
    return {
      ...result,
      editUrls: Object.fromEntries(
        result.drafts.map((draft) => [draft.draftId, draftPageUrl(origin, draft)])
      ),
    };
  return result;
}

export function createMarketingRequestHandler(app: MarketingApp, origin: string) {
  const secure = new URL(origin).protocol === 'https:';
  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', origin);
    if (url.origin !== origin) throw new HttpError(400, 'Địa chỉ không hợp lệ.');
    const path = url.pathname;
    const method = req.method;
    if (method !== 'GET' && method !== 'POST')
      throw new HttpError(405, 'Phương thức không được hỗ trợ.');
    if (path === '/demo/today' && method === 'GET') {
      html(res, 'Hôm nay · Dữ liệu mẫu', renderTodayDemo());
      return;
    }
    if (path.startsWith('/api/')) {
      if (method !== 'POST') throw new HttpError(405, 'Phương thức không được hỗ trợ.');
      if (path === '/api/marketing/attribution/events') {
        sendJson(res, await app.attribution.ingest(bearer(req), await jsonBody(req)));
        return;
      }
      if (path !== '/api/marketing/operations')
        throw new HttpError(404, 'Không tìm thấy thao tác.');
      const actor = await app.accounts.authenticate(bearer(req));
      if (actor?.channel !== 'bearer') {
        sendJson(res, {
          ok: false,
          error: { code: 'UNAUTHENTICATED', message: 'Khóa trợ lý không hợp lệ.' },
        });
        return;
      }
      const result = await app.execute(actor, await jsonBody(req));
      sendJson(res, withEditUrls(origin, result));
      return;
    }
    const session = readSession(req.headers.cookie);
    const actor = await app.accounts.authenticate(session);
    const csrf = session && actor?.channel === 'web' ? csrfToken(session) : '';
    if (path === '/' && method === 'GET') {
      if (actor?.channel === 'web') {
        const workspaces = await app.accounts.listWorkspaces(actor);
        html(
          res,
          'Không gian làm việc',
          workspaces.length
            ? `<section><ul class="item-list">${workspaces.map((workspace) => `<li class="linked-row"><a class="list-link" href="${workspacePath(workspace.id)}"><span class="row-title">${e(workspace.name)}</span>${chevron}</a></li>`).join('')}</ul></section>`
            : '<p class="muted">Chưa có không gian làm việc.</p>',
          csrf
        );
        return;
      }
      html(
        res,
        'Đăng nhập',
        `${postForm('/login', '', `${field('Khóa chủ sở hữu', 'credential', 'password')}<button>Đăng nhập</button>`)}<nav><a href="/setup">Tạo không gian làm việc</a><a href="/demo/today">Xem bảng Hôm nay mẫu</a></nav>`
      );
      return;
    }
    if (path === '/setup') {
      if (method === 'GET') {
        html(
          res,
          'Tạo không gian làm việc',
          postForm(
            path,
            '',
            `${field('Mã thiết lập', 'setupToken', 'password')}${field('Tên không gian làm việc', 'name')}${field('Múi giờ IANA', 'timeZone', 'text', 'Asia/Ho_Chi_Minh')}<button>Tạo không gian làm việc</button>`
          )
        );
        return;
      }
      const form = await formBody(req, origin);
      const { workspace, credential } = await app.accounts.setupWorkspace(
        form.get('setupToken') ?? '',
        { name: form.get('name') ?? '', timeZone: form.get('timeZone') ?? '' }
      );
      const token = await app.accounts.createWebSession(credential);
      setSession(res, secure, token);
      html(
        res,
        'Lưu khóa chủ sở hữu',
        `<p>Dùng khóa này để đăng nhập lại. Trang chỉ hiển thị khóa một lần.</p><pre>${e(credential)}</pre><p><a href="${workspacePath(workspace.id)}">Mở ${e(workspace.name)}</a></p>`,
        csrfToken(token)
      );
      return;
    }
    if (path === '/login' && method === 'POST') {
      const form = await formBody(req, origin);
      setSession(res, secure, await app.accounts.createWebSession(form.get('credential') ?? ''));
      redirect(res, '/');
      return;
    }
    if (!session || actor?.channel !== 'web') {
      redirect(res, '/');
      return;
    }
    if (path === '/logout' && method === 'POST') {
      await formBody(req, origin, session);
      await app.accounts.endWebSession(session);
      setSession(res, secure);
      redirect(res, '/');
      return;
    }
    if (path === '/oauth/threads/callback' && method === 'GET') {
      const state = url.searchParams.get('state');
      const code = url.searchParams.get('code');
      if (!state || !code)
        throw new HttpError(
          400,
          'Threads chưa cấp quyền. Hãy quay lại không gian làm việc để thử lại.'
        );
      const account = await app.accounts.completeConnection(actor, state, code);
      redirect(res, workspacePath(account.workspaceId));
      return;
    }
    const workspaceRoute = /^\/workspaces\/([a-zA-Z0-9_-]+)(?:\/([a-z]+))?$/.exec(path);
    const accountRoute =
      /^\/workspaces\/([a-zA-Z0-9_-]+)\/accounts\/([a-zA-Z0-9_-]+)\/(drafts|report|inbox|experiments)(?:\/([a-zA-Z0-9_-]+))?$/.exec(
        path
      );
    const workspaceId = workspaceRoute?.[1] ?? accountRoute?.[1];
    const workspace =
      workspaceId &&
      (await app.accounts.listWorkspaces(actor)).find((item) => item.id === workspaceId);
    if (!workspace) throw new HttpError(404, 'Không tìm thấy không gian làm việc.');
    const form = method === 'POST' ? await formBody(req, origin, session) : undefined;
    const ctx = { app, actor, res, origin, csrf, workspace, form, query: url.searchParams };
    if (accountRoute) await accountPage(ctx, accountRoute[2], accountRoute[3], accountRoute[4]);
    else await workspacePage(ctx, workspaceRoute?.[2]);
  }

  return (req: IncomingMessage, res: ServerResponse) => {
    void handle(req, res).catch((error: unknown) => {
      const status =
        error instanceof HttpError
          ? error.status
          : error instanceof MarketingAccessError || error instanceof ProfileError
            ? byCode[error.code]
            : error instanceof ZodError || error instanceof AttributionConfigError
              ? 400
              : 500;
      const message =
        error instanceof HttpError ||
        error instanceof MarketingAccessError ||
        error instanceof ProfileError ||
        error instanceof AttributionConfigError
          ? error.message
          : error instanceof ZodError
            ? 'Kiểm tra lại các trường trong biểu mẫu.'
            : 'Không thể hoàn tất yêu cầu. Hãy thử lại.';
      if (status === 500)
        console.error(
          'Marketing request failed:',
          error instanceof Error ? error.name : typeof error
        );
      if (req.url?.startsWith('/api/')) {
        respond(
          res,
          status,
          'application/json',
          JSON.stringify({
            ok: false,
            error: { code: status === 500 ? 'INTERNAL_ERROR' : 'INVALID_INPUT', message },
          })
        );
      } else {
        respond(
          res,
          status,
          'text/html',
          page(
            'Yêu cầu chưa hoàn tất',
            `<p>${e(message)}</p><p><a href="/">Về không gian làm việc</a></p>`
          )
        );
      }
    });
  };
}

export function createMarketingServer(app: MarketingApp, origin: string) {
  return createServer(createMarketingRequestHandler(app, origin));
}
