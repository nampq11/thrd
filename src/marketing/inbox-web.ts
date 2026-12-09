import { randomUUID } from 'node:crypto';
import type { MarketingActor } from './accounts.js';
import type { DraftScope } from './draft-store.js';
import { HttpError } from './http.js';
import { inboxOperations, type InboxOperation } from './inbox-contract.js';
import type { InboxService } from './inbox.js';
import { accountPath, escapeHtml as e, hidden, postForm } from './page.js';

const stateNames = { new: 'Mới', assigned: 'Đang xử lý', resolved: 'Đã xử lý' };
const categoryNames = { question: 'Câu hỏi', feedback: 'Góp ý', other: 'Khác' };
const syncNames = {
  complete: 'Đã đồng bộ',
  more: 'Còn dữ liệu, chọn đồng bộ để tiếp tục',
  restarted: 'Con trỏ đã hết hạn, đồng bộ lại để tiếp tục',
  permission: 'Threads chưa cấp quyền. Kiểm tra quyền của ứng dụng và kết nối lại tài khoản',
  reconnect: 'Cần kết nối lại tài khoản Threads',
  unavailable: 'Chưa lấy được dữ liệu. Có thể đồng bộ lại từ vị trí đã lưu',
};
const errorStatus: Record<string, number> = {
  INVALID_INPUT: 400,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  INVALID_STATE: 409,
  REVISION_CONFLICT: 409,
  IDEMPOTENCY_CONFLICT: 409,
};

type InboxList = Extract<Awaited<ReturnType<InboxService['list']>>, { ok: true }>;
type InboxViewItem = InboxList['items'][number];

interface InboxPageOptions {
  inbox: InboxService;
  actor: MarketingActor;
  scope: DraftScope;
  username: string;
  nav: string;
  csrf: string;
  form?: URLSearchParams;
  query?: URLSearchParams;
  itemId?: string;
  timeZone?: string;
}

function check<T extends { ok: true }>(
  result: T | { ok: false; error: { code: string; message: string } }
): T {
  if (result.ok) return result;
  throw new HttpError(errorStatus[result.error.code] ?? 400, result.error.message);
}

function checkForm(data: unknown): InboxOperation {
  for (const schema of inboxOperations) {
    const result = schema.safeParse(data);
    if (result.success) return result.data;
  }
  throw new HttpError(400, 'Kiểm tra lại các trường trong biểu mẫu hộp thư.');
}

function optionList(labels: Record<string, string>, current?: string): string {
  return Object.entries(labels)
    .map(
      ([key, label]) =>
        `<option value="${e(key)}"${current === key ? ' selected' : ''}>${e(label)}</option>`
    )
    .join('');
}

function itemLabel(item: InboxViewItem) {
  return item.kinds.map((kind) => (kind === 'reply' ? 'Phản hồi' : 'Lượt nhắc tên')).join(' · ');
}

function syncStatus(query: URLSearchParams | undefined) {
  const labels = [
    { key: 'replies', label: 'Phản hồi' },
    { key: 'mentions', label: 'Lượt nhắc tên' },
  ].flatMap(({ key, label }) => {
    const status = query?.get(key);
    if (!status || !Object.hasOwn(syncNames, status)) return [];
    return [
      `<li><strong>${label}</strong> · ${e(syncNames[status as keyof typeof syncNames])}</li>`,
    ];
  });
  return labels.length ? `<ul aria-live="polite">${labels.join('')}</ul>` : '';
}

export async function handleInboxPage(
  options: InboxPageOptions
): Promise<{ title: string; body: string } | { redirect: string }> {
  const { inbox, actor, scope, username, nav, csrf, form, query, itemId, timeZone } = options;
  const base = `${accountPath(scope.workspaceId, scope.accountId)}/inbox`;
  const path = itemId ? `${base}/${encodeURIComponent(itemId)}` : base;
  if (form) {
    const intent = form.get('intent');
    if (!itemId && intent === 'sync') {
      const result = await inbox.execute(actor, { ...scope, operation: 'inbox.sync' });
      if (!result.ok) check(result);
      if ('sync' in result) {
        const status = new URLSearchParams({
          replies: result.sync.replies.status,
          mentions: result.sync.mentions.status,
        });
        return { redirect: `${base}?${status}` };
      }
      throw new HttpError(409, 'Chưa đồng bộ được hộp thư.');
    }
    if (!itemId) throw new HttpError(400, 'Chọn một mục trong hộp thư.');
    const request =
      intent === 'update'
        ? {
            ...scope,
            itemId,
            operation: 'inbox.update',
            expectedRevision: Number(form.get('revision')),
            status: form.get('status'),
            category: form.get('category'),
            assigneeId: form.get('assigneeId') || null,
            flagSensitive: form.has('flagSensitive') || undefined,
            reviewSensitive: form.has('reviewSensitive') || undefined,
          }
        : intent === 'reply'
          ? {
              ...scope,
              itemId,
              operation: 'inbox.reply',
              idempotencyKey: form.get('idempotencyKey'),
              text: form.get('text'),
            }
          : intent === 'idea'
            ? { ...scope, itemId, operation: 'inbox.idea' }
            : null;
    if (!request) throw new HttpError(400, 'Thao tác hộp thư không hợp lệ.');
    check(await inbox.execute(actor, checkForm(request)));
    return { redirect: intent === 'idea' ? `${path}?idea=saved` : path };
  }

  const { items, ideas } = check<InboxList>(await inbox.list(actor, scope));
  if (!itemId) {
    const rows = items.map(
      (item) =>
        `<li><a href="${base}/${item.id}">${item.sensitive ? 'Mục nhạy cảm' : e(item.username ? `@${item.username}` : itemLabel(item))}</a> · ${itemLabel(item)} · ${stateNames[item.status]}${item.text && !item.sensitive ? `<p class="post-text">${e(item.text.slice(0, 180))}</p>` : ''}</li>`
    );
    const ideaEntries = ideas.map((idea) => `<li>${e(idea.question)}</li>`);
    return {
      title: 'Hộp thư',
      body: `${nav}<p>Tài khoản <strong>@${e(username)}</strong></p>${postForm(base, csrf, `${hidden('intent', 'sync')}<button>Đồng bộ Threads</button>`)}${syncStatus(query)}${rows.length ? `<ul>${rows.join('')}</ul>` : '<p>Chưa có phản hồi hoặc lượt nhắc tên.</p>'}${ideaEntries.length ? `<section><h2>Ý tưởng nội dung</h2><ul>${ideaEntries.join('')}</ul></section>` : ''}`,
    };
  }

  const item = items.find((entry) => entry.id === itemId);
  if (!item) throw new HttpError(404, 'Không tìm thấy mục trong hộp thư.');
  const assignees = (await inbox.listAssignees(actor, scope)).filter(
    (entry) => !item.sensitive || entry.id === actor.actorId
  );
  const assigneeOptions = {
    '': 'Chưa giao',
    ...Object.fromEntries(assignees.map(({ id, name }) => [id, name])),
  };
  const date = new Intl.DateTimeFormat('vi-VN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone,
  }).format(new Date(item.timestamp));
  const update = postForm(
    path,
    csrf,
    `${hidden('intent', 'update')}${hidden('revision', item.revision)}<label>Phân loại<select name="category">${optionList(categoryNames, item.category)}</select></label><label>Trạng thái<select name="status">${optionList(stateNames, item.status)}</select></label><label>Người xử lý<select name="assigneeId">${optionList(assigneeOptions, item.assigneeId ?? '')}</select></label>${!item.sensitive ? '<label><span><input type="checkbox" name="flagSensitive"> Đánh dấu nội dung nhạy cảm</span></label>' : item.reviewedBy ? '' : '<label><span><input type="checkbox" name="reviewSensitive"> Tôi đã kiểm tra nội dung nhạy cảm</span></label>'}<button>Lưu thay đổi</button>`
  );
  const replyForm =
    item.replyId || item.status === 'resolved' || (item.sensitive && !item.reviewedBy)
      ? ''
      : postForm(
          path,
          csrf,
          `${hidden('intent', 'reply')}${hidden('idempotencyKey', randomUUID())}<label>Phản hồi công khai từ @${e(username)}<textarea name="text" required></textarea></label><button>Gửi phản hồi</button>`
        );
  const ideaForm =
    item.recurring >= 2
      ? postForm(
          path,
          csrf,
          `${hidden('intent', 'idea')}<p>${item.recurring} mục có cùng câu hỏi.</p><button class="secondary">Lưu thành ý tưởng</button>`
        )
      : '';
  const savedIdea =
    query?.get('idea') === 'saved' && ideas.some((idea) => idea.question === item.text);
  const link = item.permalink ? `<p><a href="${e(item.permalink)}">Xem trên Threads</a></p>` : '';
  return {
    title: itemLabel(item),
    body: `${nav}<p><a href="${base}">Về hộp thư @${e(username)}</a></p><article><p>${e(item.username ? `@${item.username}` : 'Người dùng Threads')} · ${e(date)} · ${stateNames[item.status]}</p>${item.sensitive ? `<p><strong>Mục nhạy cảm</strong> · ${item.reviewedBy ? 'Chủ workspace đã kiểm tra.' : 'Chủ workspace cần kiểm tra trước khi phản hồi.'}</p>` : ''}${item.text ? `<p class="post-text">${e(item.text)}</p>` : ''}${link}</article>${update}${item.suggestedReply ? `<section><h2>Gợi ý từ FAQ đã xác nhận</h2><p class="post-text">${e(item.suggestedReply)}</p></section>` : ''}${item.replyId ? `<p>Đã gửi phản hồi <code>${e(item.replyId)}</code>.</p>` : ''}${replyForm}${savedIdea ? '<p role="status">Đã lưu ý tưởng nội dung.</p>' : ''}${ideaForm}`,
  };
}
