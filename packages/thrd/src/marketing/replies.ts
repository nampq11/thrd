import { createHash } from 'node:crypto';
import type { z } from 'zod';
import { MarketingAccessError, type MarketingAccounts, type MarketingActor } from './accounts.js';
import type { MarketingReplySchema } from './adapter.js';
import { draftFailure } from './draft-store.js';
import { PublishingError, type PublishingCredentials, type ThreadsPublisher } from './scheduler.js';
import type { MarketingStore } from './store.js';

type ReplyRequest = z.infer<typeof MarketingReplySchema>;
interface StoredReply {
  fingerprint: string;
  replyId?: string;
}

// The transaction's discriminated result; `pending` means an earlier request already holds every key.
type Reservation =
  | { kind: 'reserved' }
  | { kind: 'pending'; entry: StoredReply }
  | { kind: 'conflict'; conflict: StoredReply }
  | { kind: 'already-replied' };

export class MarketingReplies {
  private readonly section;

  constructor(
    store: MarketingStore,
    private readonly accounts: MarketingAccounts,
    private readonly publisher: ThreadsPublisher
  ) {
    this.section = store.section<{ replies: Record<string, StoredReply> }>('replies', () => ({
      replies: {},
    }));
  }

  async reply(
    actor: MarketingActor,
    request: ReplyRequest,
    options: { inboxReply?: 'first' | 'retry'; verifyTarget?: () => Promise<void> } = {}
  ) {
    const { workspaceId, accountId, idempotencyKey, threadId, text } = request;
    if (!(await this.accounts.authorize(actor, workspaceId, accountId, 'post.reply'))) {
      return draftFailure('FORBIDDEN', 'Bạn không có quyền trả lời từ tài khoản Threads này.');
    }
    const keys = [JSON.stringify([actor.actorId, workspaceId, accountId, idempotencyKey])];
    const inboxKey = JSON.stringify(['inbox', workspaceId, accountId, threadId]);
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([threadId, text]))
      .digest('hex');
    const original = await this.section.transact<Reservation>((state) => {
      if (
        options.inboxReply === 'first' ||
        (options.inboxReply === 'retry' && state.replies[inboxKey]?.fingerprint === fingerprint)
      ) {
        keys.push(inboxKey);
      }
      const existing = keys.flatMap((key) => (state.replies[key] ? [state.replies[key]] : []));
      const conflict = existing.find((entry) => entry.fingerprint !== fingerprint);
      if (conflict) {
        // A settled inbox entry with an unused request key: this item was already replied to.
        const alreadyReplied =
          conflict.replyId !== undefined && !state.replies[keys[0]] && keys.includes(inboxKey);
        return alreadyReplied ? { kind: 'already-replied' } : { kind: 'conflict', conflict };
      }
      const settled = existing.find((entry) => entry.replyId);
      if (existing.length) {
        const entry = settled ?? existing[0];
        for (const key of keys) state.replies[key] ??= entry;
        return { kind: 'pending', entry };
      }
      for (const key of keys) state.replies[key] = { fingerprint };
      return { kind: 'reserved' };
    });
    if (original.kind === 'already-replied') {
      return draftFailure(
        'INVALID_STATE',
        'Mục này đã có phản hồi. Dùng `post.reply` với khóa mới nếu cần gửi thêm.'
      );
    }
    if (original.kind === 'conflict') {
      return draftFailure('IDEMPOTENCY_CONFLICT', 'Khóa thử lại đã được dùng cho yêu cầu khác.');
    }
    if (original.kind === 'pending') {
      return original.entry.replyId
        ? { ok: true as const, reply: { id: original.entry.replyId, threadId } }
        : draftFailure('INVALID_STATE', 'Phản hồi đang được gửi hoặc cần kiểm tra trên Threads.');
    }

    let dispatched = false;
    let credentials: PublishingCredentials | undefined;
    let replyId: string;
    try {
      if (!this.publisher.createReplyContainer) {
        throw new MarketingAccessError('INVALID_STATE', 'Máy chủ chưa bật gửi phản hồi Threads.');
      }
      credentials = await this.accounts.getReplyCredentials(actor, workspaceId, accountId);
      const containerId = await this.publisher.createReplyContainer(credentials, threadId, text);
      await options.verifyTarget?.();
      credentials = await this.accounts.getReplyCredentials(actor, workspaceId, accountId);
      dispatched = true;
      replyId = await this.publisher.publish(credentials, containerId);
    } catch (error) {
      const reconnect = error instanceof PublishingError && error.reason === 'reconnect';
      const quota = error instanceof PublishingError && error.reason === 'quota';
      if (!dispatched || reconnect || quota) {
        await this.section.transact((state) => {
          for (const key of keys) delete state.replies[key];
        });
      }
      if (reconnect && credentials) {
        await this.accounts.markPublishingCredentialsInvalid(
          workspaceId,
          accountId,
          credentials.accessToken
        );
      }
      if (error instanceof MarketingAccessError) return draftFailure(error.code, error.message);
      if (reconnect) return draftFailure('INVALID_STATE', 'Hãy kết nối lại tài khoản Threads.');
      if (quota)
        return draftFailure('INVALID_STATE', 'Threads đang giới hạn lượt gửi. Hãy thử lại sau.');
      return draftFailure(
        'INVALID_STATE',
        dispatched
          ? 'Chưa rõ kết quả. Kiểm tra trên Threads trước khi gửi lại bằng yêu cầu mới.'
          : 'Chưa thể chuẩn bị phản hồi trên Threads. Hãy thử lại.'
      );
    }
    await this.section.transact((state) => {
      for (const key of keys) state.replies[key] = { fingerprint, replyId };
    });
    return { ok: true as const, reply: { id: replyId, threadId } };
  }
}
