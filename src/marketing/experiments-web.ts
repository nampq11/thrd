import type { MarketingError, MarketingWorkspace } from '../types/marketing.js';
import type { MarketingActor } from './accounts.js';
import { ExperimentReportInput, type Experiment, type ExperimentService } from './experiments.js';
import type { ThreadMetrics } from './experiments-meta.js';
import { HttpError } from './http.js';
import { escapeHtml as e, field, hidden, postForm } from './page.js';

const threadsUnavailableLabels = {
  excluded: 'Bài không cùng CTA hoặc liên kết đích với thử nghiệm',
  disabled: 'Chưa bật đọc chỉ số Threads',
  permission: 'Tài khoản chưa cấp quyền đọc chỉ số',
  error: 'Không đọc được chỉ số Threads',
};

interface ExperimentPageContext {
  actor: MarketingActor;
  workspace: MarketingWorkspace;
  accountId: string;
  base: string;
  csrf: string;
  form?: URLSearchParams;
  query: URLSearchParams;
  owner: boolean;
}

type Success = Extract<Awaited<ReturnType<ExperimentService['report']>>, { report: object }>;
type Report = Success['report'];
type ExperimentPageResult = { redirect: string } | { title: string; body: string };

function fail(error: MarketingError): never {
  const status = error.code === 'NOT_FOUND' ? 404 : error.code === 'INVALID_STATE' ? 409 : 400;
  throw new HttpError(status, error.message);
}

function selector(
  label: string,
  name: string,
  options: Array<{ value: string; text: string }>,
  current?: string,
  required = true
): string {
  const values = options
    .map(
      ({ value, text }) =>
        `<option value="${e(value)}"${value === current ? ' selected' : ''}>${e(text)}</option>`
    )
    .join('');
  return `<label>${e(label)}<select name="${e(name)}"${required ? ' required' : ''}>${values}</select></label>`;
}

function experimentUrl(path: string, experimentId: string, weekStart?: string): string {
  const query = new URLSearchParams({ experiment: experimentId });
  if (weekStart) query.set('weekStart', weekStart);
  return `${path}?${query}`;
}

function settingsForm(
  path: string,
  csrf: string,
  configuration: Awaited<ReturnType<ExperimentService['configuration']>>
) {
  const { campaigns, profiles } = configuration;
  if (!campaigns.length || !profiles.length)
    return '<p>Tạo chiến dịch và xác nhận hồ sơ sản phẩm để bắt đầu thử nghiệm.</p>';
  return `<section><h2>Thử nghiệm mới</h2>${postForm(
    path,
    csrf,
    `${field('Tên thử nghiệm', 'name')}${selector(
      'Chiến dịch',
      'campaignId',
      campaigns.map((item) => ({ value: item.campaignId, text: item.name }))
    )}${selector(
      'Hồ sơ lưu ghi chú',
      'profileId',
      profiles.map((item) => ({ value: item.profileId, text: item.content.name }))
    )}${field('CTA chung', 'callToAction')}${field('Liên kết đích chung', 'destination', 'url')}${field('Cửa sổ đo sau khi đăng (giờ)', 'windowHours', 'number', '168')}${field('Cách viết A', 'variantA')}${field('Cách viết B', 'variantB')}<button name="intent" value="create">Tạo thử nghiệm</button>`
  )}</section>`;
}

const countFormatter = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 });
const count = (value?: number | null) => (value == null ? '—' : countFormatter.format(value));
const attributionLabels = {
  disconnected: 'Chưa kết nối đo lường',
  incomplete_coverage: 'Thiếu dữ liệu từ đầu cửa sổ đo',
  missing_timestamps: 'Dữ liệu cũ thiếu thời điểm sự kiện',
  excluded: 'Bài đã đổi CTA hoặc liên kết đích',
};
const comparisonLabels = {
  incomplete: 'Còn cửa sổ đo đang mở hoặc chưa đủ dữ liệu.',
  small_sample: 'Mẫu còn nhỏ. Chưa thể kết luận cách viết nào hiệu quả hơn.',
  descriptive: 'Các số liệu mô tả hiệu quả quan sát được của hai cách viết.',
};
const metricColumns: Array<{ key: keyof ThreadMetrics; label: string }> = [
  { key: 'likes', label: 'thích' },
  { key: 'replies', label: 'phản hồi' },
  { key: 'reposts', label: 'đăng lại' },
  { key: 'quotes', label: 'trích dẫn' },
  { key: 'shares', label: 'chia sẻ' },
];

function renderReport(path: string, base: string, report: Report) {
  const { experiment, posts, groups, comparison, weekStart, weekEndExclusive, timeZone, minimums } =
    report;
  const groupRows = groups
    .map(
      (group) =>
        `<tr><th scope="row">${group.variant} · ${e(group.variant === 'A' ? experiment.variantA : experiment.variantB)}</th><td>${group.completedPosts}/${group.posts}${group.excludedPosts ? ` · Loại ${group.excludedPosts}` : ''}</td><td>${group.attributionPosts}/${group.posts}</td><td>${count(group.arrivals)}</td><td>${count(group.firstMessages)}</td><td>${count(group.firstMessagesPer100Arrivals)}</td></tr>`
    )
    .join('');
  const timestamp = new Intl.DateTimeFormat('vi-VN', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone,
  });
  const postRows = posts
    .map((post) => {
      const { attribution, threads } = post;
      const metrics = threads.status === 'available' ? threads.lifetime : undefined;
      const interactions = metricColumns
        .filter(({ key }) => metrics?.[key] !== undefined)
        .map(({ key, label }) => `${count(metrics?.[key])} ${label}`)
        .join(', ');
      const state =
        post.state === 'measuring'
          ? 'Đang đo'
          : post.state === 'complete'
            ? 'Đã hết cửa sổ đo'
            : 'Không đủ điều kiện so sánh';
      const attributionCells =
        attribution.status === 'available'
          ? `<td>${attribution.arrivals}</td><td>${attribution.firstMessages}</td>`
          : `<td colspan="2">${e(attributionLabels[attribution.status])}</td>`;
      const threadsNote =
        threads.status === 'available'
          ? `<br><small>Đọc lúc ${e(timestamp.format(new Date(threads.observedAt)))}</small>`
          : `<br><small>${e(threadsUnavailableLabels[threads.reason])}</small>`;
      return `<tr><th scope="row"><a href="${base}/drafts/${encodeURIComponent(post.draftId)}">${e(post.postCode)}</a> · ${post.variant}</th><td>${e(timestamp.format(new Date(post.startsAt)))} – ${e(timestamp.format(new Date(post.endsAt)))}<br><small>${state}</small></td>${attributionCells}<td>${count(metrics?.views)}</td><td>${interactions || '—'}${threadsNote}</td></tr>`;
    })
    .join('');
  return `<section><h2>${e(experiment.name)}</h2><p>CTA ${e(experiment.callToAction)} · <a href="${e(experiment.destination)}">Liên kết đích</a> · Cửa sổ ${experiment.windowHours} giờ</p><form method="get" action="${e(path)}">${hidden('experiment', experiment.experimentId)}${field('Ngày thứ Hai bắt đầu tuần', 'weekStart', 'date', weekStart)}<button>Xem tuần</button></form><p>Bài đăng trong kỳ từ ${e(weekStart)} đến trước ${e(weekEndExclusive)} · ${e(timeZone)}</p><p>${comparisonLabels[comparison]} Ngưỡng tham khảo của mỗi biến thể là ${minimums.postsPerVariant} bài đã hết cửa sổ đo và ${minimums.arrivalsPerVariant} phiên đến.</p><div class="table"><table><thead><tr><th>Cách viết</th><th>Bài đã hết kỳ / tổng bài</th><th>Bài có dữ liệu / tổng bài</th><th>Phiên đến</th><th>Lần gửi tin đầu</th><th>Lần gửi đầu / 100 phiên đến</th></tr></thead><tbody>${groupRows}</tbody></table></div></section>${posts.length ? `<section><h2>Kết quả từng bài</h2><p>Phiên đến và lần gửi đầu được tính trong cửa sổ sau khi đăng. Threads cung cấp lượt xem và tương tác cộng dồn đến lúc đọc. Dấu — biểu thị số liệu chưa có.</p><div class="table"><table><thead><tr><th>Mã bài</th><th>Cửa sổ đo</th><th>Phiên đến</th><th>Lần gửi tin đầu</th><th>Lượt xem cộng dồn</th><th>Tương tác cộng dồn</th></tr></thead><tbody>${postRows}</tbody></table></div></section>` : '<p>Chưa có bài đã đăng thuộc thử nghiệm trong tuần này.</p>'}`;
}

function assignmentForms(
  path: string,
  base: string,
  csrf: string,
  report: Report,
  configuration: Awaited<ReturnType<ExperimentService['configuration']>>
) {
  const { experiment, weekStart } = report;
  const assignments = new Map(
    experiment.assignments.map(({ draftId, variant }) => [draftId, variant])
  );
  const drafts = configuration.drafts.filter(
    ({ draftId, status }) => assignments.has(draftId) || status === 'draft' || status === 'approved'
  );
  const options = [
    { value: '', text: 'Chưa gán' },
    { value: 'A', text: `A · ${experiment.variantA}` },
    { value: 'B', text: `B · ${experiment.variantB}` },
  ];
  const identity = `${hidden('experimentId', experiment.experimentId)}${hidden('weekStart', weekStart)}`;
  const assign = drafts
    .map((draft) => {
      const variant = assignments.get(draft.draftId) ?? '';
      const link = `<a href="${base}/drafts/${encodeURIComponent(draft.draftId)}">${e(draft.postCode)}</a>`;
      if (draft.status === 'scheduled' || draft.status === 'published') {
        const choice = options.find(({ value }) => value === variant)?.text ?? '';
        const status = draft.status === 'scheduled' ? 'Đã hẹn giờ' : 'Đã đăng';
        return `<li>${link} · ${e(choice)} · ${status}</li>`;
      }
      const input = selector('Cách viết', 'variant', options, variant, false);
      const form = postForm(
        path,
        csrf,
        `${identity}${hidden('draftId', draft.draftId)}${input}<button name="intent" value="assign">Lưu biến thể</button>`
      );
      return `<li>${link}${form}</li>`;
    })
    .join('');
  const profile = configuration.profiles.find(
    ({ profileId }) => profileId === experiment.profileId
  );
  const note = profile?.writingNotes?.find(
    (entry) => entry.experimentId === experiment.experimentId && entry.weekStart === weekStart
  );
  return `<section><h2>Gắn cách viết trước khi hẹn giờ</h2>${assign ? `<ul>${assign}</ul>` : '<p>Chưa có bản nháp phù hợp trong chiến dịch để gắn biến thể.</p>'}</section><section><h2>Ghi chú cách viết</h2>${profile ? `<p>Lưu vào hồ sơ ${e(profile.content.name)}.</p>` : ''}${postForm(path, csrf, `${identity}<label>Ghi chú tuần này<textarea name="text" maxlength="2000" required>${e(note?.text ?? '')}</textarea></label><button name="intent" value="note">Lưu vào hồ sơ</button>`)}</section>`;
}

function experimentList(path: string, experiments: Experiment[]) {
  if (!experiments.length) return '<p>Chưa có thử nghiệm trên tài khoản này.</p>';
  return `<ul>${experiments.map((item) => `<li><a href="${e(experimentUrl(path, item.experimentId))}">${e(item.name)}</a></li>`).join('')}</ul>`;
}

export async function experimentPage(
  service: ExperimentService,
  context: ExperimentPageContext
): Promise<ExperimentPageResult> {
  const { actor, workspace, accountId, base, csrf, form, query, owner } = context;
  const scope = { workspaceId: workspace.id, accountId };
  const path = `${base}/experiments`;
  if (form) {
    if (!owner) throw new HttpError(403, 'Chỉ chủ không gian làm việc có thể cập nhật thử nghiệm.');
    const intent = form.get('intent');
    if (intent === 'create') {
      const result = await service.create(scope, {
        ...Object.fromEntries(form),
        windowHours: Number(form.get('windowHours')),
      });
      if (!result.ok) fail(result.error);
      return { redirect: experimentUrl(path, result.experiment.experimentId) };
    }
    const selection = ExperimentReportInput.parse({
      operation: 'experiment.report',
      ...scope,
      experimentId: form.get('experimentId'),
      weekStart: form.get('weekStart'),
    });
    if (!selection.experimentId) throw new HttpError(400, 'Chọn thử nghiệm.');
    const result =
      intent === 'assign'
        ? await service.assign(scope, {
            experimentId: selection.experimentId,
            draftId: form.get('draftId'),
            variant: form.get('variant') || null,
          })
        : intent === 'note'
          ? await service.saveNote(scope, {
              experimentId: selection.experimentId,
              weekStart: selection.weekStart,
              text: form.get('text'),
            })
          : null;
    if (!result) throw new HttpError(400, 'Thao tác thử nghiệm không hợp lệ.');
    if (!result.ok) fail(result.error);
    return { redirect: experimentUrl(path, selection.experimentId, selection.weekStart) };
  }
  const selection = ExperimentReportInput.parse({
    operation: 'experiment.report',
    ...scope,
    experimentId: query.get('experiment') ?? undefined,
    weekStart: query.get('weekStart') ?? undefined,
  });
  const result = await service.report(selection, workspace.timeZone, actor);
  if (!result.ok) fail(result.error);
  const config = owner ? await service.configuration(scope, selection.experimentId) : undefined;
  const title = 'Báo cáo tuần và thử nghiệm';
  if ('experiments' in result && result.experiments) {
    return {
      title,
      body:
        experimentList(path, result.experiments) + (config ? settingsForm(path, csrf, config) : ''),
    };
  }
  if (!result.report) throw new HttpError(404, 'Không tìm thấy báo cáo.');
  return {
    title,
    body: `<p><a href="${e(path)}">Tất cả thử nghiệm</a></p>${renderReport(path, base, result.report)}${config ? assignmentForms(path, base, csrf, result.report, config) : ''}`,
  };
}
