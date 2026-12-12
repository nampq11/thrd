import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { MarketingAccountSchema, type MarketingDraft } from '../types/marketing.js';
import { MarketingAccessError, type MarketingActor } from './accounts.js';
import type { AttributionService, WindowAttribution } from './attribution.js';
import { draftFailure, draftSection, findDraft, type DraftScope } from './draft-store.js';
import type { ThreadMetrics } from './experiments-meta.js';
import type { ProfileService } from './profiles.js';
import type { MarketingStore } from './store.js';

const metricsCacheMs = 15 * 60_000;

const accountScope = MarketingAccountSchema.pick({ workspaceId: true, accountId: true }).shape;
const id = accountScope.workspaceId.max(128);
const dayMs = 86_400_000;
const hourMs = 3_600_000;
const maximumPosts = 24;
const minimumPosts = 3;
const minimumArrivals = 100;
const weekStartSchema = z
  .string()
  .date()
  .refine((value) => {
    const date = new Date(value);
    return date.getUTCDay() === 1 && date.getUTCFullYear() >= 2000 && date.getUTCFullYear() <= 9998;
  }, 'Chọn ngày thứ Hai bắt đầu tuần.');

export const ExperimentReportInput = z.object({
  operation: z.literal('experiment.report'),
  ...accountScope,
  experimentId: id.optional(),
  weekStart: weekStartSchema.optional(),
});

const destinationSchema = z
  .string()
  .trim()
  .max(2048)
  .url()
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password
      );
    } catch {
      return false;
    }
  });

const settingsSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    campaignId: id,
    profileId: id,
    callToAction: z.string().trim().min(1).max(500),
    destination: destinationSchema,
    windowHours: z.number().int().min(1).max(336),
    variantA: z.string().trim().min(1).max(120),
    variantB: z.string().trim().min(1).max(120),
  })
  .refine(({ variantA, variantB }) => variantA.toLowerCase() !== variantB.toLowerCase());

const variantSchema = z.enum(['A', 'B']);
type Variant = z.infer<typeof variantSchema>;
const assignmentSchema = z.object({
  experimentId: id,
  draftId: id,
  variant: variantSchema.nullable(),
});
const noteSchema = z.object({
  experimentId: id,
  weekStart: weekStartSchema,
  text: z.string().trim().min(1).max(2000),
});

export interface Experiment extends DraftScope, z.infer<typeof settingsSchema> {
  experimentId: string;
  assignments: Array<{ draftId: string; variant: Variant }>;
}

type ReportSelection = DraftScope & Omit<z.infer<typeof ExperimentReportInput>, 'operation'>;
type PublishedDraft = Extract<MarketingDraft, { status: 'published' }>;

type ReportPost = {
  draftId: string;
  postCode: string;
  variant: Variant;
  startsAt: string;
  endsAt: string;
  state: 'measuring' | 'complete' | 'content_mismatch';
  attribution: WindowAttribution | { status: 'excluded' };
  threads:
    | { status: 'available'; lifetime: ThreadMetrics; observedAt: string }
    | { status: 'unavailable'; reason: 'excluded' | 'disabled' | 'permission' | 'error' };
};

interface ExperimentOptions {
  attribution: Pick<AttributionService, 'windowedReport'>;
  profiles: Pick<ProfileService, 'get' | 'list' | 'saveWritingNote'>;
  now?: () => Date;
  readThreadMetrics?: (
    actor: MarketingActor,
    scope: DraftScope,
    postId: string
  ) => Promise<ThreadMetrics>;
}

function ownsScope(item: DraftScope, scope: DraftScope): boolean {
  return item.workspaceId === scope.workspaceId && item.accountId === scope.accountId;
}

function canonicalDestination(value: string): string {
  const url = new URL(value);
  // A post's generated tracking parameters identify the post without changing where the visitor lands.
  for (const key of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'thrd_visit']) {
    url.searchParams.delete(key);
  }
  return url.href;
}

function sameContent(experiment: Experiment, draft: MarketingDraft): boolean {
  const link = destinationSchema.safeParse(draft.content.linkUrl);
  return (
    draft.content.callToAction === experiment.callToAction &&
    link.success &&
    canonicalDestination(link.data) === experiment.destination
  );
}

function calendarDate(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant);
  const part = (name: string) => parts.find(({ type }) => type === name)?.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function experimentWeek(now: Date, timeZone: string) {
  const localDay = new Date(calendarDate(now, timeZone));
  const daysSinceMonday = (localDay.getUTCDay() + 6) % 7;
  return new Date(localDay.getTime() - daysSinceMonday * dayMs).toISOString().slice(0, 10);
}

function summarizeVariant(variant: Variant, posts: readonly ReportPost[]) {
  const rows = posts.filter(
    (post) => post.variant === variant && post.state !== 'content_mismatch'
  );
  let arrivals = 0;
  let firstMessages = 0;
  let availablePosts = 0;
  for (const row of rows) {
    if (row.attribution.status !== 'available') continue;
    availablePosts++;
    arrivals += row.attribution.arrivals;
    firstMessages += row.attribution.firstMessages;
  }
  return {
    variant,
    posts: rows.length,
    completedPosts: rows.filter((row) => row.state === 'complete').length,
    excludedPosts: posts.filter(
      (row) => row.variant === variant && row.state === 'content_mismatch'
    ).length,
    attributionPosts: availablePosts,
    arrivals: availablePosts ? arrivals : null,
    firstMessages: availablePosts ? firstMessages : null,
    firstMessagesPer100Arrivals: arrivals ? (firstMessages * 100) / arrivals : null,
  };
}

export class ExperimentService {
  private readonly drafts;
  private readonly now;
  private readonly metricsCache = new Map<string, { at: number; metrics: ThreadMetrics }>();

  constructor(
    store: MarketingStore,
    private readonly options: ExperimentOptions
  ) {
    this.drafts = draftSection(store);
    this.now = options.now ?? (() => new Date());
  }

  async list(scope: DraftScope) {
    const state = await this.drafts.read();
    return (state.experiments ?? []).filter((item) => ownsScope(item, scope));
  }

  async configuration(scope: DraftScope, experimentId?: string) {
    const [state, profiles] = await Promise.all([
      this.drafts.read(),
      this.options.profiles.list(scope.workspaceId),
    ]);
    const experiment = state.experiments?.find(
      (item) => item.experimentId === experimentId && ownsScope(item, scope)
    );
    return {
      campaigns: state.campaigns.filter((campaign) => campaign.workspaceId === scope.workspaceId),
      profiles,
      drafts: experiment
        ? state.drafts.filter(
            (draft) => ownsScope(draft, scope) && draft.campaignId === experiment.campaignId
          )
        : [],
    };
  }

  async create(scope: DraftScope, input: unknown) {
    const parsed = settingsSchema.safeParse(input);
    if (!parsed.success)
      return draftFailure(
        'INVALID_INPUT',
        'Kiểm tra tên thử nghiệm, CTA, liên kết, biến thể và số giờ đo (1–336).'
      );
    const settings = parsed.data;
    if (!(await this.options.profiles.get(scope.workspaceId, settings.profileId))) {
      return draftFailure('NOT_FOUND', 'Không tìm thấy hồ sơ trong không gian làm việc này.');
    }
    return this.drafts.transact((state) => {
      if (
        !state.campaigns.some(
          ({ workspaceId, campaignId }) =>
            workspaceId === scope.workspaceId && campaignId === settings.campaignId
        )
      ) {
        return draftFailure(
          'NOT_FOUND',
          'Không tìm thấy chiến dịch trong không gian làm việc này.'
        );
      }
      const experiment: Experiment = {
        ...scope,
        ...settings,
        experimentId: randomUUID(),
        destination: canonicalDestination(settings.destination),
        assignments: [],
      };
      state.experiments ??= [];
      state.experiments.push(experiment);
      return { ok: true as const, experiment };
    });
  }

  async assign(scope: DraftScope, input: unknown) {
    const parsed = assignmentSchema.safeParse(input);
    if (!parsed.success) return draftFailure('INVALID_INPUT', 'Kiểm tra bài và biến thể.');
    const { experimentId, draftId, variant } = parsed.data;
    return this.drafts.transact((state) => {
      const experiment = state.experiments?.find(
        (item) => item.experimentId === experimentId && ownsScope(item, scope)
      );
      const draft = findDraft(state, { ...scope, draftId });
      if (!experiment || !draft || draft.campaignId !== experiment.campaignId) {
        return draftFailure('NOT_FOUND', 'Không tìm thấy bài trong chiến dịch của thử nghiệm này.');
      }
      if (draft.status === 'published' || draft.status === 'scheduled') {
        return draftFailure('INVALID_STATE', 'Chọn biến thể trước khi hẹn giờ bài viết.');
      }
      const index = experiment.assignments.findIndex((item) => item.draftId === draftId);
      if (variant === null) {
        if (index >= 0) experiment.assignments.splice(index, 1);
        return { ok: true as const };
      }
      if (!sameContent(experiment, draft)) {
        return draftFailure(
          'INVALID_INPUT',
          'Bài cần dùng cùng CTA và liên kết đích với thử nghiệm.'
        );
      }
      if (index < 0 && experiment.assignments.length >= maximumPosts) {
        return draftFailure('INVALID_STATE', `Mỗi thử nghiệm hỗ trợ tối đa ${maximumPosts} bài.`);
      }
      const assignment = { draftId, variant };
      if (index < 0) experiment.assignments.push(assignment);
      else experiment.assignments[index] = assignment;
      return { ok: true as const };
    });
  }

  async saveNote(scope: DraftScope, input: unknown) {
    const parsed = noteSchema.safeParse(input);
    if (!parsed.success) return draftFailure('INVALID_INPUT', 'Kiểm tra tuần và nội dung ghi chú.');
    const experiment = (await this.list(scope)).find(
      (entry) => entry.experimentId === parsed.data.experimentId
    );
    if (
      !experiment ||
      !(await this.options.profiles.saveWritingNote(
        scope.workspaceId,
        experiment.profileId,
        parsed.data
      ))
    ) {
      return draftFailure('NOT_FOUND', 'Không tìm thấy thử nghiệm hoặc hồ sơ.');
    }
    return { ok: true as const };
  }

  async report(selection: ReportSelection, timeZone: string, actor: MarketingActor) {
    const { workspaceId, accountId, experimentId } = selection;
    const scope = { workspaceId, accountId };
    const state = await this.drafts.read();
    const experiments = (state.experiments ?? []).filter((entry) => ownsScope(entry, scope));
    if (!experimentId) return { ok: true as const, experiments };
    const experiment = experiments.find((entry) => entry.experimentId === experimentId);
    if (!experiment)
      return draftFailure('NOT_FOUND', 'Không tìm thấy thử nghiệm trên tài khoản này.');
    const now = this.now();
    const weekStart = selection.weekStart ?? experimentWeek(now, timeZone);
    const weekEnd = new Date(Date.parse(weekStart) + 7 * dayMs).toISOString().slice(0, 10);
    const assignments = new Map(
      experiment.assignments.map((entry) => [entry.draftId, entry.variant])
    );
    const published = state.drafts.filter((draft): draft is PublishedDraft => {
      if (
        draft.status !== 'published' ||
        !ownsScope(draft, scope) ||
        !assignments.has(draft.draftId)
      )
        return false;
      const date = calendarDate(new Date(draft.publication.publishedAt), timeZone);
      return date >= weekStart && date < weekEnd;
    });
    const windows = published.map((draft) => {
      const publishedAt = Date.parse(draft.publication.publishedAt);
      return {
        draft,
        draftId: draft.draftId,
        startsAt: new Date(publishedAt).toISOString(),
        endsAt: new Date(publishedAt + experiment.windowHours * hourMs).toISOString(),
        eligible: sameContent(experiment, draft),
      };
    });
    const measured = await this.options.attribution.windowedReport(
      workspaceId,
      windows.filter((entry) => entry.eligible)
    );
    const posts: ReportPost[] = await Promise.all(
      windows.map(async ({ draft, draftId, startsAt, endsAt, eligible }) => ({
        draftId,
        postCode: draft.postCode,
        variant: assignments.get(draftId)!,
        startsAt,
        endsAt,
        state: eligible
          ? now.getTime() < Date.parse(endsAt)
            ? 'measuring'
            : 'complete'
          : 'content_mismatch',
        attribution: eligible
          ? (measured.get(draftId) ?? { status: 'incomplete_coverage' })
          : { status: 'excluded' },
        threads: eligible
          ? await this.metrics(actor, scope, draft.publication.threadsPostId)
          : { status: 'unavailable', reason: 'excluded' },
      }))
    );
    const groups = [summarizeVariant('A', posts), summarizeVariant('B', posts)];
    const comparison: 'incomplete' | 'small_sample' | 'descriptive' = groups.some(
      (group) => group.posts !== group.completedPosts || group.posts !== group.attributionPosts
    )
      ? 'incomplete'
      : groups.some(
            (group) => group.posts < minimumPosts || (group.arrivals ?? 0) < minimumArrivals
          )
        ? 'small_sample'
        : 'descriptive';
    return {
      ok: true as const,
      report: {
        experiment,
        weekStart,
        weekEndExclusive: weekEnd,
        timeZone,
        posts,
        groups,
        comparison,
        minimums: { postsPerVariant: minimumPosts, arrivalsPerVariant: minimumArrivals },
      },
    };
  }

  private async metrics(
    actor: MarketingActor,
    scope: DraftScope,
    postId: string
  ): Promise<ReportPost['threads']> {
    if (!this.options.readThreadMetrics) return { status: 'unavailable', reason: 'disabled' };
    const key = JSON.stringify([scope.workspaceId, scope.accountId, postId]);
    const cached = this.metricsCache.get(key);
    const now = this.now();
    if (cached && now.getTime() - cached.at < metricsCacheMs) {
      return this.observation(cached.metrics, now);
    }
    try {
      const metrics = await this.options.readThreadMetrics(actor, scope, postId);
      this.metricsCache.set(key, { at: now.getTime(), metrics });
      return this.observation(metrics, now);
    } catch (error) {
      // One post's missing insights permission or upstream failure must not drop the whole report.
      console.error(
        `Threads insights unavailable for post ${postId}:`,
        error instanceof Error ? error.name : typeof error
      );
      return {
        status: 'unavailable',
        reason: error instanceof MarketingAccessError ? 'permission' : 'error',
      };
    }
  }

  private observation(metrics: ThreadMetrics, now: Date): ReportPost['threads'] {
    return Object.keys(metrics).length
      ? { status: 'available', lifetime: metrics, observedAt: now.toISOString() }
      : { status: 'unavailable', reason: 'error' };
  }
}
