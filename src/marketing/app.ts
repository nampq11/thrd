import { MarketingAccountPermissionSchema } from '../types/marketing.js';
import {
  emptyMarketingAccounts,
  MarketingAccounts,
  MarketingAccessError,
  type MarketingActor,
  type MarketingThreadsOAuth,
} from './accounts.js';
import { MarketingOperationSchema, MarketingOperationScopeSchema } from './adapter.js';
import { AttributionService } from './attribution.js';
import { draftFailure, draftSection, type DraftScope } from './draft-store.js';
import { DraftService } from './drafts.js';
import { ExperimentService } from './experiments.js';
import { readMetaThreadMetrics } from './experiments-meta.js';
import type { InboxSource } from './inbox-source.js';
import { InboxService } from './inbox.js';
import { publicationReport } from './publication-report.js';
import { ProfileService } from './profiles.js';
import { MarketingReplies } from './replies.js';
import { SchedulerService, type ScheduledPublisher } from './scheduler.js';
import { MarketingStore } from './store.js';

interface MarketingOptions {
  directory: string;
  setupToken: string;
  workerToken?: string;
  oauth?: MarketingThreadsOAuth;
  publisher: ScheduledPublisher;
  inboxSource?: InboxSource;
  enableThreadMetrics?: boolean;
  now?: () => Date;
}

export function createMarketingApp(options: MarketingOptions) {
  const store = new MarketingStore(options.directory);
  const accounts = new MarketingAccounts(store.section('accounts', emptyMarketingAccounts), {
    setupToken: options.setupToken,
    oauth: options.oauth,
    now: options.now && (() => options.now!().getTime()),
  });
  const profiles = new ProfileService(store, options.now);
  const authorizeAccount = accounts.authorizeActorId.bind(accounts);
  const drafts = new DraftService(store, {
    authorizeAccount,
    authorizeWorkspace: accounts.canReadWorkspaceByActorId.bind(accounts),
    authorizeCampaignCreation: accounts.isOwnerByActorId.bind(accounts),
    findProfile: (workspaceId, reference) =>
      profiles.get(workspaceId, reference.profileId, reference.profileVersion),
    now: options.now,
  });
  const attribution = new AttributionService(store, options.now);
  const replies = new MarketingReplies(store, accounts, options.publisher);
  const inbox = new InboxService(
    store,
    accounts,
    profiles,
    replies,
    options.inboxSource,
    options.now
  );
  const experiments = new ExperimentService(store, {
    attribution,
    profiles,
    now: options.now,
    readThreadMetrics: options.enableThreadMetrics
      ? async (actor, { workspaceId, accountId }, postId) =>
          readMetaThreadMetrics(
            await accounts.getReportCredentials(actor, workspaceId, accountId),
            postId
          )
      : undefined,
  });
  const scheduler = new SchedulerService(store, {
    authorize: authorizeAccount,
    getPublishingCredentials: async (actorId, workspaceId, accountId) => {
      const worker = await accounts.authenticate(options.workerToken);
      if (worker?.actorId !== actorId || !(await accounts.isPublisher(worker))) return null;
      try {
        return await accounts.getPublishingCredentials(worker, workspaceId, accountId);
      } catch (error) {
        if (error instanceof MarketingAccessError) return null;
        throw error;
      }
    },
    invalidatePublishingCredentials: accounts.markPublishingCredentialsInvalid.bind(accounts),
    publisher: options.publisher,
    now: options.now,
  });

  async function execute(actor: MarketingActor, data: unknown) {
    const input = MarketingOperationScopeSchema.safeParse(data);
    if (!input.success) return draftFailure('INVALID_INPUT', 'Tham số thao tác không hợp lệ.');
    const tokenScope = await accounts.agentScope(actor);
    const { workspaceId: requestedWorkspaceId, accountId: requestedAccountId } = input.data;
    // Check account overrides even on workspace-only operations, whose schemas strip accountId.
    if (
      tokenScope &&
      ((requestedWorkspaceId !== undefined && requestedWorkspaceId !== tokenScope.workspaceId) ||
        (requestedAccountId !== undefined && requestedAccountId !== tokenScope.accountId))
    ) {
      return draftFailure('FORBIDDEN', 'Khóa trợ lý không có quyền truy cập phạm vi này.');
    }
    const parsed = MarketingOperationSchema.safeParse({ ...tokenScope, ...input.data });
    if (!parsed.success) return draftFailure('INVALID_INPUT', 'Tham số thao tác không hợp lệ.');
    const request = parsed.data;
    const { workspaceId, operation } = request;
    if (!(await accounts.canReadWorkspace(actor, workspaceId))) {
      return draftFailure('FORBIDDEN', 'Bạn không có quyền truy cập không gian làm việc này.');
    }
    switch (operation) {
      case 'workspace.status': {
        const account = (await accounts.listAccounts(actor, workspaceId)).find(
          (item) => item.accountId === request.accountId
        );
        if (!account)
          return draftFailure('FORBIDDEN', 'Bạn không có quyền truy cập tài khoản này.');
        const permissions = await Promise.all(
          MarketingAccountPermissionSchema.options.map(async (permission) =>
            (await accounts.authorize(actor, workspaceId, account.accountId, permission))
              ? permission
              : null
          )
        );
        return {
          ok: true as const,
          account,
          campaigns: (await draftSection(store).read()).campaigns.filter(
            (item) => item.workspaceId === workspaceId
          ),
          permissions: permissions.filter((permission) => permission !== null),
        };
      }
      case 'profile.read': {
        const profile = await profiles.get(workspaceId, request.profileId, request.version);
        return profile
          ? { ok: true as const, profile }
          : draftFailure('NOT_FOUND', 'Không tìm thấy hồ sơ.');
      }
      case 'profile.list':
        return { ok: true as const, profiles: await profiles.list(workspaceId) };
      case 'draft.read':
        return drafts.get(actor.actorId, request);
      case 'draft.list':
        return drafts.list(actor.actorId, request);
      case 'draft.create':
      case 'draft.edit':
      case 'draft.approve':
        return drafts.mutate(actor.actorId, request);
      case 'draft.schedule':
      case 'draft.cancelSchedule':
        return scheduler.mutate(actor.actorId, request);
      case 'report.read':
        return readReport(actor, request);
      case 'experiment.report': {
        if (!(await accounts.authorize(actor, workspaceId, request.accountId, 'report.read'))) {
          return draftFailure('FORBIDDEN', 'Bạn không có quyền xem báo cáo cho tài khoản này.');
        }
        const workspace = (await accounts.listWorkspaces(actor)).find(
          (item) => item.id === workspaceId
        );
        if (!workspace)
          return draftFailure('FORBIDDEN', 'Bạn không còn quyền truy cập workspace này.');
        return experiments.report(request, workspace.timeZone, actor);
      }
      case 'post.reply':
        return inbox.replyThread(actor, request);
      case 'post.publish':
        return draftFailure('FORBIDDEN', 'Bài hẹn giờ được xuất bản bởi tiến trình có quyền đăng.');
      default:
        return inbox.execute(actor, request);
    }
  }

  async function readReport(actor: MarketingActor, request: DraftScope & { campaignId?: string }) {
    const { workspaceId, accountId, campaignId } = request;
    if (!(await accounts.authorize(actor, workspaceId, accountId, 'report.read'))) {
      return draftFailure('FORBIDDEN', 'Bạn không có quyền xem báo cáo cho tài khoản này.');
    }
    const section = await draftSection(store).read();
    const campaign = campaignId
      ? section.campaigns.find(
          (item) => item.workspaceId === workspaceId && item.campaignId === campaignId
        )
      : undefined;
    if (campaignId && !campaign) return draftFailure('NOT_FOUND', 'Không tìm thấy chiến dịch.');
    const measured = await attribution.report(workspaceId, accountId);
    const publishing = publicationReport(
      section,
      { workspaceId, accountId, campaignCode: campaign?.campaignCode },
      (options.now?.() ?? new Date()).getTime()
    );
    return {
      ok: true as const,
      report: {
        status: measured.status,
        posts: measured.posts
          .filter((row) => !campaign || row.campaignCode === campaign.campaignCode)
          .map((row) => ({ ...row, publication: publishing.posts.get(row.draftId) ?? null })),
        publishing: publishing.summary,
      },
    };
  }

  async function resolvePublication(
    actor: MarketingActor,
    location: { workspaceId: string; accountId: string; draftId: string; expectedRevision: number },
    outcome: { postId: string } | { confirmedUnpublished: true }
  ) {
    const { workspaceId, accountId, draftId } = location;
    if (!(await accounts.isOwner(actor, workspaceId))) {
      return draftFailure('FORBIDDEN', 'Chỉ chủ workspace có thể xác nhận kết quả xuất bản.');
    }
    if ('confirmedUnpublished' in outcome) {
      return scheduler.resolveReview(actor.actorId, location, outcome);
    }
    if (!outcome.postId || outcome.postId.length > 2048) {
      return draftFailure('INVALID_INPUT', 'Nhập liên kết hoặc ID bài đã đăng trên Threads.');
    }
    const job = (await scheduler.list(actor.actorId, location)).find(
      (entry) => entry.draftId === draftId && entry.status === 'needs_review'
    );
    if (!job) return draftFailure('INVALID_STATE', 'Chỉ xử lý được lịch đang cần kiểm tra.');
    const account = (await accounts.listAccounts(actor, workspaceId)).find(
      (item) => item.accountId === accountId
    );
    if (!account) return draftFailure('NOT_FOUND', 'Không tìm thấy tài khoản Threads.');
    const credentials = await accounts.getPublishingCredentials(actor, workspaceId, accountId);
    const publication = await options.publisher
      .getOwnedPublication?.(credentials, outcome.postId, account.username)
      .catch(() => null);
    const lastDispatch = [...job.history].reverse().find((entry) => entry.status === 'dispatching');
    const earliest = Math.floor(Date.parse(lastDispatch?.at ?? job.publishAt) / 1000) * 1000;
    if (!publication || Date.parse(publication.publishedAt) < earliest) {
      return draftFailure(
        'INVALID_INPUT',
        'Không xác minh được bài đã đăng cho lịch và tài khoản Threads này.'
      );
    }
    if (!(await accounts.isOwner(actor, workspaceId))) {
      return draftFailure('FORBIDDEN', 'Chỉ chủ workspace có thể xác nhận kết quả xuất bản.');
    }
    return scheduler.resolveReview(actor.actorId, location, { publication });
  }

  async function runWorker() {
    const worker = await accounts.authenticate(options.workerToken);
    if (!worker || !(await accounts.isPublisher(worker)))
      throw new Error('Set THRD_MARKETING_WORKER_TOKEN to an active publishing credential.');
    return scheduler.runDue(worker.actorId);
  }

  return {
    accounts,
    profiles,
    drafts,
    attribution,
    inbox,
    experiments,
    scheduler,
    execute,
    readReport,
    resolvePublication,
    runWorker,
    oauthConfigured: Boolean(options.oauth),
  };
}

export type MarketingApp = ReturnType<typeof createMarketingApp>;
