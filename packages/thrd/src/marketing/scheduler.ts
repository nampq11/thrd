import { randomUUID } from 'node:crypto';
import {
  MarketingMutationSchema,
  MarketingTimeZoneSchema,
  type MarketingDraft,
  type MarketingMutationResult,
} from '../types/marketing.js';
import {
  applyIdempotency,
  checkExpectedRevision,
  draftFailure,
  draftSection,
  findDraft,
  saveDraft,
  type DraftScope,
  type DraftState,
} from './draft-store.js';
import type { MarketingStore } from './store.js';

type ScheduledDraft = Extract<MarketingDraft, { status: 'scheduled' }>;
type DraftContent = MarketingDraft['content'];
export type ThreadsPublication = Extract<MarketingDraft, { status: 'published' }>['publication'];
export type PublishingCredentials = { userId: string; accessToken: string };
export type ContainerStatus = 'IN_PROGRESS' | 'FINISHED' | 'ERROR' | 'EXPIRED' | 'PUBLISHED';

export type ReconciliationResult =
  | { status: 'published'; publication: ThreadsPublication }
  | { status: 'published_unidentified' }
  | { status: 'terminal_unpublished' }
  | { status: 'unknown' };

export interface ThreadsPublisher {
  hasQuota(credentials: PublishingCredentials): Promise<boolean>;
  createContainer(credentials: PublishingCredentials, content: DraftContent): Promise<string>;
  getContainerStatus(
    credentials: PublishingCredentials,
    containerId: string
  ): Promise<ContainerStatus>;
  publish(credentials: PublishingCredentials, containerId: string): Promise<string>;
  getPublication(credentials: PublishingCredentials, postId: string): Promise<ThreadsPublication>;
  createReplyContainer?(
    credentials: PublishingCredentials,
    threadId: string,
    text: string
  ): Promise<string>;
  getOwnedPublication?(
    credentials: PublishingCredentials,
    postId: string,
    username: string
  ): Promise<ThreadsPublication | null>;
  reconcile(credentials: PublishingCredentials, containerId: string): Promise<ReconciliationResult>;
}

export type ScheduledPublisher = ThreadsPublisher;

export class PublishingError extends Error {
  constructor(readonly reason: 'reconnect' | 'quota' | 'invalid_content' | 'unavailable') {
    super(reason);
  }
}

type JobStatus =
  | 'pending'
  | 'preparing'
  | 'dispatching'
  | 'confirming'
  | 'retrying'
  | 'reconnecting'
  | 'needs_review'
  | 'failed'
  | 'published'
  | 'canceled';

/**
 * Why a job reached its current state. Owners read these, so the web labels every value; the
 * closed list makes a new reason fail to compile until it has a label.
 */
export type JobReason =
  | 'draft_changed'
  | 'credentials_unavailable'
  | 'quota_reached'
  | 'container_processing'
  | 'container_unavailable'
  | 'confirmed_unpublished'
  | 'published_id_unknown'
  | 'unexpected_published_container'
  | 'publish_outcome_unknown'
  | 'publication_id_mismatch'
  | 'missing_container_id'
  | 'invalid_content'
  | 'unavailable'
  | 'manually_confirmed_publication'
  | 'manually_confirmed_unpublished';

type HistoryEntry = {
  at: string;
  status: JobStatus;
  reason?: JobReason;
  actorId?: string;
};

export interface ScheduledJob extends DraftScope {
  jobId: string;
  draftId: string;
  draftRevision: number;
  publishAt: string;
  timeZone: string;
  status: JobStatus;
  history: HistoryEntry[];
  failures: number;
  nextAttemptAt: string;
  lease?: { id: string; expiresAt: number };
  dispatchStarted?: boolean;
  containerId?: string;
  threadsPostId?: string;
}

export function requiresPublicationReference(job: ScheduledJob): boolean {
  return (
    Boolean(job.threadsPostId) ||
    job.history.some(
      ({ reason }) =>
        reason === 'published_id_unknown' || reason === 'unexpected_published_container'
    )
  );
}

type PublishingPermission = 'draft.read' | 'draft.schedule' | 'post.publish';

export interface SchedulerOptions {
  authorize(
    actorId: string,
    workspaceId: string,
    accountId: string,
    permission: PublishingPermission
  ): Promise<boolean>;
  getPublishingCredentials(
    workerActorId: string,
    workspaceId: string,
    accountId: string
  ): Promise<PublishingCredentials | null>;
  publisher: ThreadsPublisher;
  invalidatePublishingCredentials?(
    workspaceId: string,
    accountId: string,
    accessToken: string
  ): Promise<void>;
  now?: () => Date;
  leaseMs?: number;
  retryMs?: number;
}

const terminalStatuses = new Set<JobStatus>(['needs_review', 'failed', 'published', 'canceled']);

function recordStatus(job: ScheduledJob, status: JobStatus, at: number, reason?: JobReason) {
  job.status = status;
  const last = job.history.at(-1);
  if (last?.status !== status || last.reason !== reason) {
    job.history.push({ at: new Date(at).toISOString(), status, ...(reason && { reason }) });
  }
}

function activeJob(state: DraftState, draftId: string): ScheduledJob | undefined {
  return state.jobs?.find(
    (job) => job.draftId === draftId && job.status !== 'canceled' && job.status !== 'published'
  );
}

export function cancelDraftScheduleForEdit(
  state: DraftState,
  draftId: string,
  now = Date.now()
): boolean {
  const job = activeJob(state, draftId);
  if (!job) return true;
  if (job.dispatchStarted) return false;
  delete job.lease;
  recordStatus(job, 'canceled', now);
  return true;
}

function restoreApproval(draft: ScheduledDraft): Extract<MarketingDraft, { status: 'approved' }> {
  const approved: Extract<MarketingDraft, { status: 'approved' }> & { schedule?: unknown } = {
    ...draft,
    status: 'approved',
    revision: draft.revision + 1,
  };
  delete approved.schedule;
  return approved;
}

export function formatScheduledPostText(content: DraftContent): string {
  const paragraphs = [content.text];
  const optional = [content.callToAction, content.linkUrl];
  for (const paragraph of optional) {
    if (paragraph && !paragraphs.includes(paragraph) && !content.text.includes(paragraph)) {
      paragraphs.push(paragraph);
    }
  }
  return paragraphs.join('\n\n');
}

export function resolveLocalPublishAt(localDateTime: string, timeZone: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(localDateTime)) {
    throw new Error('Enter a date and time in YYYY-MM-DDTHH:mm format.');
  }
  const assumedUtc = Date.parse(localDateTime + ':00Z');
  if (
    !Number.isFinite(assumedUtc) ||
    new Date(assumedUtc).toISOString().slice(0, 16) !== localDateTime
  ) {
    throw new Error('Enter a valid calendar date and time.');
  }
  MarketingTimeZoneSchema.parse(timeZone);
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    calendar: 'iso8601',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const format = (candidate: number): string => {
    const parts = Object.fromEntries(
      formatter.formatToParts(candidate).map(({ type, value }) => [type, value])
    );
    return `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}Z`;
  };

  // Different offsets before and after a clock change can map to the same local time.
  const hour = 60 * 60 * 1000;
  const candidates = new Set<number>();
  for (const shift of [-36, -24, -12, 0, 12, 24, 36]) {
    const sample = assumedUtc + shift * hour;
    const offset = Date.parse(format(sample)) - sample;
    const candidate = assumedUtc - offset;
    if (format(candidate) === localDateTime + ':00Z') candidates.add(candidate);
  }
  if (candidates.size !== 1) throw new Error('Choose a local time outside the clock change.');
  return new Date([...candidates][0]).toISOString();
}

function isDue(job: ScheduledJob, now: number): boolean {
  return (
    !terminalStatuses.has(job.status) &&
    Date.parse(job.publishAt) <= now &&
    Date.parse(job.nextAttemptAt) <= now &&
    (!job.lease || job.lease.expiresAt <= now)
  );
}

type Claim = { job: ScheduledJob; draft: ScheduledDraft; leaseId: string };

export class SchedulerService {
  private readonly section;
  private readonly now;
  private readonly leaseMs;
  private readonly retryMs;

  constructor(
    store: MarketingStore,
    private readonly options: SchedulerOptions
  ) {
    this.section = draftSection(store);
    const now = options.now;
    this.now = now ? () => now().getTime() : Date.now;
    this.leaseMs = options.leaseMs ?? 2 * 60_000;
    this.retryMs = options.retryMs ?? 60_000;
  }

  async mutate(actorId: string, input: unknown): Promise<MarketingMutationResult> {
    const parsed = MarketingMutationSchema.safeParse(input);
    if (!parsed.success) return draftFailure('INVALID_INPUT', 'Invalid scheduling request.');
    const request = parsed.data;
    if (request.operation !== 'draft.schedule' && request.operation !== 'draft.cancelSchedule') {
      return draftFailure('INVALID_INPUT', 'Unsupported scheduling operation.');
    }

    const { workspaceId, accountId } = request;
    return this.section.transact(async (state) => {
      if (!(await this.options.authorize(actorId, workspaceId, accountId, 'draft.schedule'))) {
        return draftFailure('FORBIDDEN', 'This actor cannot manage the schedule for this account.');
      }
      return applyIdempotency(state, actorId, request, () => {
        const draft = findDraft(state, request);
        if (!draft) return draftFailure('NOT_FOUND', 'Draft not found.');
        const conflict = checkExpectedRevision(draft, request.expectedRevision);
        if (conflict) return conflict;

        const now = this.now();
        if (request.operation === 'draft.cancelSchedule') {
          if (draft.status !== 'scheduled') {
            return draftFailure('INVALID_STATE', 'Only a scheduled draft can be canceled.');
          }
          if (!cancelDraftScheduleForEdit(state, draft.draftId, now)) {
            return draftFailure(
              'INVALID_STATE',
              'Publication must be confirmed before it can be changed.'
            );
          }
          const updated = restoreApproval(draft);
          saveDraft(state, updated);
          return { ok: true, draft: updated };
        }
        if (draft.status !== 'approved' && draft.status !== 'scheduled') {
          return draftFailure('INVALID_STATE', 'Only an approved draft can be scheduled.');
        }
        if (Date.parse(request.schedule.publishAt) <= now) {
          return draftFailure('INVALID_INPUT', 'Choose a future publication time.');
        }
        if ([...formatScheduledPostText(draft.content)].length > 500) {
          return draftFailure(
            'INVALID_INPUT',
            'The post text, CTA and link exceed 500 characters.'
          );
        }
        if (!cancelDraftScheduleForEdit(state, draft.draftId, now)) {
          return draftFailure(
            'INVALID_STATE',
            'Publication must be confirmed before it can be changed.'
          );
        }
        const updated: ScheduledDraft = {
          ...draft,
          status: 'scheduled',
          revision: draft.revision + 1,
          schedule: request.schedule,
        };
        const job: ScheduledJob = {
          workspaceId,
          accountId,
          draftId: draft.draftId,
          draftRevision: updated.revision,
          jobId: randomUUID(),
          publishAt: request.schedule.publishAt,
          timeZone: request.schedule.timeZone,
          status: 'pending',
          history: [],
          failures: 0,
          nextAttemptAt: request.schedule.publishAt,
        };
        recordStatus(job, 'pending', now);
        (state.jobs ??= []).push(job);
        saveDraft(state, updated);
        return { ok: true, draft: updated };
      });
    });
  }

  async resolveReview(
    actorId: string,
    location: DraftScope & { draftId: string; expectedRevision: number },
    resolution: { publication: ThreadsPublication } | { confirmedUnpublished: true }
  ): Promise<MarketingMutationResult> {
    const { workspaceId, accountId } = location;
    return this.section.transact(async (state) => {
      if (!(await this.options.authorize(actorId, workspaceId, accountId, 'draft.schedule'))) {
        return draftFailure('FORBIDDEN', 'Bạn không có quyền xử lý lịch cho tài khoản này.');
      }
      const draft = findDraft(state, location);
      if (!draft) return draftFailure('NOT_FOUND', 'Không tìm thấy bản nháp.');
      const conflict = checkExpectedRevision(draft, location.expectedRevision);
      if (conflict) return conflict;
      const job = activeJob(state, draft.draftId);
      if (
        draft.status !== 'scheduled' ||
        !job ||
        job.status !== 'needs_review' ||
        job.draftRevision !== draft.revision
      ) {
        return draftFailure('INVALID_STATE', 'Chỉ xử lý được lịch đang cần kiểm tra.');
      }
      const publication = 'publication' in resolution ? resolution.publication : undefined;
      if (
        (!publication && requiresPublicationReference(job)) ||
        (job.threadsPostId && publication?.threadsPostId !== job.threadsPostId)
      ) {
        return draftFailure('INVALID_STATE', 'Hãy xác nhận đúng ID bài đã được Threads trả về.');
      }
      const now = this.now();
      let updated: MarketingDraft;
      if (publication) {
        updated = { ...draft, revision: draft.revision + 1, status: 'published', publication };
        job.threadsPostId = publication.threadsPostId;
        recordStatus(job, 'published', now, 'manually_confirmed_publication');
      } else {
        updated = restoreApproval(draft);
        recordStatus(job, 'canceled', now, 'manually_confirmed_unpublished');
      }
      const entry = job.history.at(-1);
      if (entry) entry.actorId = actorId;
      delete job.lease;
      saveDraft(state, updated);
      return { ok: true, draft: updated };
    });
  }

  async list(actorId: string, scope: DraftScope): Promise<ScheduledJob[]> {
    const { workspaceId, accountId } = scope;
    const [canRead, canSchedule] = await Promise.all([
      this.options.authorize(actorId, workspaceId, accountId, 'draft.read'),
      this.options.authorize(actorId, workspaceId, accountId, 'draft.schedule'),
    ]);
    if (!canRead && !canSchedule) return [];
    const { jobs = [] } = await this.section.read();
    return jobs.filter((job) => job.workspaceId === workspaceId && job.accountId === accountId);
  }

  async runDue(workerActorId: string, limit = 20): Promise<number> {
    const now = this.now();
    const { jobs = [] } = await this.section.read();
    const due = jobs
      .filter((job) => isDue(job, now))
      .sort((left, right) => Date.parse(left.nextAttemptAt) - Date.parse(right.nextAttemptAt));
    let processed = 0;
    for (const job of due) {
      if (processed >= limit) break;
      if (
        !(await this.options.authorize(
          workerActorId,
          job.workspaceId,
          job.accountId,
          'post.publish'
        ))
      ) {
        continue;
      }
      const claim = await this.claim(job.jobId);
      if (claim) {
        await this.runClaim(workerActorId, claim);
        processed++;
      }
    }
    return processed;
  }

  private async claim(jobId: string): Promise<Claim | undefined> {
    return this.section.transact((state) => {
      const now = this.now();
      const job = state.jobs.find((entry) => entry.jobId === jobId);
      if (!job || !isDue(job, now)) return undefined;
      const draft = findDraft(state, job);
      if (draft?.status !== 'scheduled' || draft.revision !== job.draftRevision) {
        recordStatus(job, job.dispatchStarted ? 'needs_review' : 'canceled', now, 'draft_changed');
        delete job.lease;
        return undefined;
      }
      const leaseId = randomUUID();
      job.lease = { id: leaseId, expiresAt: now + this.leaseMs };
      if (!job.dispatchStarted) recordStatus(job, 'preparing', now);
      return { job, draft, leaseId };
    });
  }

  private async updateClaim(
    claim: Claim,
    update: (job: ScheduledJob, draft: ScheduledDraft, state: DraftState, now: number) => void
  ): Promise<boolean> {
    return this.section.transact((state) => {
      const now = this.now();
      const job = state.jobs.find((entry) => entry.jobId === claim.job.jobId);
      if (job?.lease?.id !== claim.leaseId || job.lease.expiresAt <= now) return false;
      const draft = findDraft(state, job);
      if (draft?.status !== 'scheduled' || draft.revision !== job.draftRevision) return false;
      update(job, draft, state, now);
      return true;
    });
  }

  private async runClaim(workerActorId: string, claim: Claim): Promise<void> {
    const { workspaceId, accountId, dispatchStarted, threadsPostId } = claim.job;
    const getCredentials = () =>
      this.options.getPublishingCredentials(workerActorId, workspaceId, accountId);
    let activeCredentials: PublishingCredentials | null = null;
    try {
      const credentials = await getCredentials();
      activeCredentials = credentials;
      if (!credentials) {
        await this.defer(claim, 'reconnecting', 'credentials_unavailable');
        return;
      }
      if (dispatchStarted) {
        if (threadsPostId) await this.confirm(claim, credentials, threadsPostId);
        else if (claim.job.containerId)
          await this.reconcile(claim, credentials, claim.job.containerId);
        else await this.review(claim, 'missing_container_id');
        return;
      }

      const containerId = await this.prepareContainer(claim, credentials);
      if (!containerId) return;
      // Re-read account permissions/token after preparation and before dispatch.
      const publishCredentials = await getCredentials();
      if (!publishCredentials || publishCredentials.userId !== credentials.userId) {
        await this.defer(claim, 'reconnecting', 'credentials_unavailable');
        return;
      }
      activeCredentials = publishCredentials;
      await this.dispatch(claim, publishCredentials, containerId);
    } catch (error) {
      if (activeCredentials && error instanceof PublishingError && error.reason === 'reconnect') {
        await this.options.invalidatePublishingCredentials?.(
          workspaceId,
          accountId,
          activeCredentials.accessToken
        );
      }
      await this.handleFailure(claim, error);
    }
  }

  private async prepareContainer(
    claim: Claim,
    credentials: PublishingCredentials
  ): Promise<string | undefined> {
    const { publisher } = this.options;
    if (!(await publisher.hasQuota(credentials))) {
      await this.defer(claim, 'retrying', 'quota_reached', 15 * this.retryMs);
      return undefined;
    }
    let containerId = claim.job.containerId;
    if (!containerId) {
      containerId = await publisher.createContainer(credentials, claim.draft.content);
      const saved = await this.updateClaim(claim, (job) => {
        job.containerId = containerId;
      });
      if (!saved) return undefined;
    }

    const status = await publisher.getContainerStatus(credentials, containerId);
    switch (status) {
      case 'FINISHED':
        return containerId;
      case 'IN_PROGRESS':
        await this.defer(claim, 'retrying', 'container_processing');
        return undefined;
      case 'ERROR':
      case 'EXPIRED':
        await this.resetContainer(claim, 'container_unavailable');
        return undefined;
      case 'PUBLISHED':
        await this.review(claim, 'unexpected_published_container');
        return undefined;
    }
  }

  private async dispatch(
    claim: Claim,
    credentials: PublishingCredentials,
    containerId: string
  ): Promise<void> {
    const persisted = await this.updateClaim(claim, (job, _draft, _state, now) => {
      job.dispatchStarted = true;
      job.lease = { id: claim.leaseId, expiresAt: now + this.leaseMs };
      recordStatus(job, 'dispatching', now);
    });
    if (!persisted) return;

    let postId: string;
    try {
      postId = await this.options.publisher.publish(credentials, containerId);
    } catch (error) {
      if (
        error instanceof PublishingError &&
        (error.reason === 'reconnect' || error.reason === 'quota')
      ) {
        // Only a definite rejection can clear the marker for an attempted publish.
        const cleared = await this.updateClaim(claim, (job) => {
          delete job.dispatchStarted;
        });
        if (cleared) throw error;
        return;
      }
      await this.reconcile(claim, credentials, containerId);
      return;
    }

    // Persist the known post ID before the separate metadata request.
    const acknowledged = await this.updateClaim(claim, (job, _draft, _state, now) => {
      job.threadsPostId = postId;
      job.lease = { id: claim.leaseId, expiresAt: now + this.leaseMs };
      recordStatus(job, 'confirming', now);
    });
    if (acknowledged) await this.confirm(claim, credentials, postId);
  }

  private async reconcile(
    claim: Claim,
    credentials: PublishingCredentials,
    containerId: string
  ): Promise<void> {
    const result = await this.options.publisher.reconcile(credentials, containerId);
    switch (result.status) {
      case 'published':
        await this.finish(claim, result.publication);
        return;
      case 'published_unidentified':
        await this.review(claim, 'published_id_unknown');
        return;
      case 'terminal_unpublished':
        await this.resetContainer(claim, 'confirmed_unpublished');
        return;
      case 'unknown':
        await this.review(claim, 'publish_outcome_unknown');
    }
  }

  private async confirm(
    claim: Claim,
    credentials: PublishingCredentials,
    postId: string
  ): Promise<void> {
    const publication = await this.options.publisher.getPublication(credentials, postId);
    if (publication.threadsPostId !== postId) {
      await this.review(claim, 'publication_id_mismatch');
      return;
    }
    await this.finish(claim, publication);
  }

  private async finish(claim: Claim, publication: ThreadsPublication): Promise<void> {
    await this.updateClaim(claim, (job, draft, state, now) => {
      saveDraft(state, {
        ...draft,
        status: 'published',
        revision: draft.revision + 1,
        publication,
      });
      job.threadsPostId = publication.threadsPostId;
      recordStatus(job, 'published', now);
      delete job.lease;
    });
  }

  private async defer(
    claim: Claim,
    status: 'reconnecting' | 'retrying',
    reason: JobReason,
    delay = this.retryMs
  ) {
    await this.updateClaim(claim, (job, _draft, _state, now) => {
      recordStatus(job, status, now, reason);
      job.nextAttemptAt = new Date(now + delay).toISOString();
      delete job.lease;
    });
  }

  private async resetContainer(claim: Claim, reason: JobReason) {
    await this.updateClaim(claim, (job, _draft, _state, now) => {
      delete job.containerId;
      delete job.dispatchStarted;
      delete job.threadsPostId;
      this.recordFailure(job, now, reason);
    });
  }

  private async review(claim: Claim, reason: JobReason) {
    await this.updateClaim(claim, (job, _draft, _state, now) => {
      job.dispatchStarted = true;
      recordStatus(job, 'needs_review', now, reason);
      delete job.lease;
    });
  }

  private async handleFailure(claim: Claim, error: unknown) {
    const reason = error instanceof PublishingError ? error.reason : 'unavailable';
    if (reason === 'reconnect') return this.defer(claim, 'reconnecting', 'credentials_unavailable');
    if (reason === 'quota')
      return this.defer(claim, 'retrying', 'quota_reached', 15 * this.retryMs);
    await this.updateClaim(claim, (job, _draft, _state, now) => {
      if (reason === 'invalid_content' && !job.dispatchStarted) {
        recordStatus(job, 'failed', now, reason);
        delete job.lease;
        return;
      }
      this.recordFailure(job, now, reason);
    });
  }

  private recordFailure(job: ScheduledJob, now: number, reason: JobReason) {
    job.failures++;
    const exhausted = job.failures >= 8;
    const status = exhausted ? (job.dispatchStarted ? 'needs_review' : 'failed') : 'retrying';
    recordStatus(job, status, now, reason);
    job.nextAttemptAt = new Date(now + this.retryMs).toISOString();
    delete job.lease;
  }
}
