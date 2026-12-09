import { MarketingAccessError, type MarketingAccounts, type MarketingActor } from './accounts.js';
import type { DraftScope } from './draft-store.js';
import { InboxSourceError, type InboxSource } from './inbox-source.js';
import {
  emptyInbox,
  importInboxItem,
  inboxScopeKey,
  type inboxSection,
  type InboxAccountState,
} from './inbox-state.js';
import type { PublishingCredentials } from './scheduler.js';

type StreamName = 'mentions' | 'replies';

export type InboxSyncResult =
  | { imported: number; status: 'complete' | 'more' | 'restarted' }
  | { imported: number; status: 'reconnect' | 'permission' | 'unavailable' };

export async function syncInbox(
  actor: MarketingActor,
  scope: DraftScope,
  username: string,
  accounts: MarketingAccounts,
  section: ReturnType<typeof inboxSection>,
  source: InboxSource
) {
  const key = inboxScopeKey(scope);
  const { workspaceId, accountId } = scope;

  async function runStream(stream: StreamName): Promise<InboxSyncResult> {
    let imported = 0;
    // Small, independent batches keep the web request bounded and let missing mentions permission
    // leave replies usable. Each successful page commits the data and its checkpoint together.
    for (let step = 0; step < 2; step++) {
      const snapshot = (await section.read()).accounts[key] ?? emptyInbox();
      const revision = snapshot[stream].revision;
      let credentials: PublishingCredentials | undefined;
      try {
        credentials = await accounts.getReplyCredentials(actor, workspaceId, accountId);
        const change = await fetchStep(source, credentials, username, stream, snapshot);
        if (!(await accounts.authorize(actor, workspaceId, accountId, 'post.reply'))) {
          return { imported, status: 'permission' };
        }
        const result = await section.transact((state) => {
          const current = (state.accounts[key] ??= emptyInbox());
          if (current[stream].revision !== revision) return null;
          const count = change.apply(current);
          current[stream].revision = revision + 1;
          return count;
        });
        if (result === null) return { imported, status: 'more' };
        imported += result;
        if (change.done) return { imported, status: 'complete' };
      } catch (error) {
        if (error instanceof MarketingAccessError) {
          return { imported, status: error.code === 'FORBIDDEN' ? 'permission' : 'reconnect' };
        }
        if (!(error instanceof InboxSourceError)) {
          // Store and lock failures are unexpected; the UI only asks to retry, so log the cause.
          console.error(
            `Inbox ${stream} sync failed:`,
            error instanceof Error ? error.name : typeof error
          );
          return { imported, status: 'unavailable' };
        }
        if (error.reason === 'reconnect' && credentials) {
          await accounts.markPublishingCredentialsInvalid(
            workspaceId,
            accountId,
            credentials.accessToken
          );
        }
        if (error.reason !== 'cursor') return { imported, status: error.reason };
        const progressed =
          stream === 'mentions'
            ? Boolean(snapshot.mentions.cursor)
            : Boolean(snapshot.replies.postCursor || snapshot.replies.batch?.replyCursor);
        if (!progressed) return { imported, status: 'unavailable' };
        await section.transact((state) => {
          // Cursors can expire. Restart just this stream; already imported items retain their state.
          const current = state.accounts[key];
          if (!current || current[stream].revision !== revision) return;
          current[stream] = { revision: revision + 1 };
        });
        console.warn(`Inbox ${stream} cursor expired; restarting this stream from the beginning.`);
        return { imported, status: 'restarted' };
      }
    }
    return { imported, status: 'more' };
  }

  const [mentions, replies] = await Promise.all([runStream('mentions'), runStream('replies')]);
  return { mentions, replies };
}

async function fetchStep(
  source: InboxSource,
  credentials: PublishingCredentials,
  username: string,
  stream: StreamName,
  state: InboxAccountState
): Promise<{ done: boolean; apply: (current: InboxAccountState) => number }> {
  if (stream === 'mentions') {
    const page = await source.mentions(credentials, state.mentions.cursor);
    return {
      done: !page.next,
      apply: (current) => {
        current.mentions.cursor = page.next;
        return page.items.filter((item) => importInboxItem(current, item, 'mention')).length;
      },
    };
  }

  const { batch, postCursor } = state.replies;
  if (!batch?.postIds.length) {
    const page = await source.posts(credentials, postCursor);
    const postIds = [...new Set(page.items)];
    return {
      done: !postIds.length && !page.next,
      apply: (current) => {
        current.replies.postCursor = postIds.length ? postCursor : page.next;
        current.replies.batch = postIds.length ? { postIds, nextPosts: page.next } : undefined;
        return 0;
      },
    };
  }

  const [postId, ...remaining] = batch.postIds;
  const page = await source.replies(credentials, postId, batch.replyCursor);
  return {
    done: !page.next && !remaining.length && !batch.nextPosts,
    apply: (current) => {
      if (page.next) {
        current.replies.batch = { ...batch, replyCursor: page.next };
      } else if (remaining.length) {
        current.replies.batch = { postIds: remaining, nextPosts: batch.nextPosts };
      } else {
        current.replies.postCursor = batch.nextPosts;
        current.replies.batch = undefined;
      }
      return page.items.filter(
        (item) =>
          item.username?.toLowerCase() !== username.toLowerCase() &&
          importInboxItem(current, item, 'reply', postId)
      ).length;
    },
  };
}
