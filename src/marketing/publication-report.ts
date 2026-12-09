import type { DraftScope, DraftState } from './draft-store.js';
import type { JobReason, ScheduledJob } from './scheduler.js';

// docs/MARKETING_PILOT.md counts a post as on time when it goes live within five minutes of its
// scheduled time.
const onTimeWindowMs = 5 * 60_000;

export type ReportScope = DraftScope & { campaignId?: string };

export interface PostPublication {
  /** Scheduled instant of the draft's latest job. */
  scheduledAt: string;
  timeZone: string;
  status: ScheduledJob['status'];
  /** Meta's publish time once the post is published. */
  publishedAt: string | null;
  onTime: boolean | null;
  /** Reason of the latest history entry that carries one. */
  reason: JobReason | null;
}

export interface PublicationSummary {
  /** Posts whose latest schedule has passed and was not canceled. */
  due: number;
  onTime: number;
  withinMinutes: number;
}

function latestReason(job: ScheduledJob): JobReason | null {
  for (let index = job.history.length - 1; index >= 0; index--) {
    const { reason } = job.history[index];
    if (reason) return reason;
  }
  return null;
}

/**
 * Publishing punctuality per post. Jobs are append-only, so a draft's latest job is its current
 * schedule. A published post is on time when Meta's publish time is at most five minutes after it.
 */
export function publicationReport(
  state: Pick<DraftState, 'drafts' | 'jobs'>,
  scope: ReportScope,
  now: number
): { posts: ReadonlyMap<string, PostPublication>; summary: PublicationSummary } {
  const { workspaceId, accountId, campaignId } = scope;
  const latestJobs = new Map<string, ScheduledJob>();
  for (const job of state.jobs ?? []) {
    if (job.workspaceId === workspaceId && job.accountId === accountId) {
      latestJobs.set(job.draftId, job);
    }
  }
  const posts = new Map<string, PostPublication>();
  const summary: PublicationSummary = {
    due: 0,
    onTime: 0,
    withinMinutes: onTimeWindowMs / 60_000,
  };
  for (const draft of state.drafts) {
    const job = latestJobs.get(draft.draftId);
    if (!job || (campaignId !== undefined && draft.campaignId !== campaignId)) continue;
    const publishedAt = draft.status === 'published' ? draft.publication.publishedAt : null;
    // Meta's clock can read slightly earlier than the schedule. That still counts as on time.
    const onTime =
      publishedAt !== null && Date.parse(publishedAt) - Date.parse(job.publishAt) <= onTimeWindowMs;
    if (job.status !== 'canceled' && Date.parse(job.publishAt) <= now) {
      summary.due++;
      if (onTime) summary.onTime++;
    }
    posts.set(draft.draftId, {
      scheduledAt: job.publishAt,
      timeZone: job.timeZone,
      status: job.status,
      publishedAt,
      onTime: publishedAt === null ? null : onTime,
      reason: latestReason(job),
    });
  }
  return { posts, summary };
}
