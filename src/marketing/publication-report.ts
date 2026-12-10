import type { DraftScope, DraftState } from './draft-store.js';
import type { JobReason, ScheduledJob } from './scheduler.js';

// docs/MARKETING_PILOT.md counts a post as on time when it goes live within five minutes of its
// scheduled time.
const onTimeWindowMinutes = 5;
const onTimeWindowMs = onTimeWindowMinutes * 60_000;

export type ReportScope = DraftScope & { campaignCode?: string };

/** The latest schedule of one post and, once Threads confirms it, the published outcome. */
export type PostPublication = {
  scheduledAt: string;
  timeZone: string;
  status: ScheduledJob['status'];
  reason: JobReason | null;
} & ({ publishedAt: string; onTime: boolean } | { publishedAt: null; onTime: null });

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
  const { workspaceId, accountId, campaignCode } = scope;
  const latestJobs = new Map<string, ScheduledJob>();
  for (const job of state.jobs ?? []) {
    if (job.workspaceId === workspaceId && job.accountId === accountId) {
      latestJobs.set(job.draftId, job);
    }
  }
  const posts = new Map<string, PostPublication>();
  const summary: PublicationSummary = { due: 0, onTime: 0, withinMinutes: onTimeWindowMinutes };
  for (const draft of state.drafts) {
    const job = latestJobs.get(draft.draftId);
    if (!job || (campaignCode !== undefined && draft.campaignCode !== campaignCode)) continue;
    const scheduledAt = Date.parse(job.publishAt);
    const publication =
      draft.status === 'published'
        ? {
            publishedAt: draft.publication.publishedAt,
            // Meta's clock can read slightly earlier than the schedule. That still counts as on time.
            onTime: Date.parse(draft.publication.publishedAt) - scheduledAt <= onTimeWindowMs,
          }
        : { publishedAt: null, onTime: null };
    if (job.status !== 'canceled' && scheduledAt <= now) {
      summary.due++;
      if (publication.onTime) summary.onTime++;
    }
    posts.set(draft.draftId, {
      scheduledAt: job.publishAt,
      timeZone: job.timeZone,
      status: job.status,
      ...publication,
      reason: latestReason(job),
    });
  }
  return { posts, summary };
}
