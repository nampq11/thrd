import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { MarketingAccessError, type MarketingAccounts, type MarketingActor } from './accounts.js';
import type { MarketingReplySchema } from './adapter.js';
import { draftFailure, draftSection, type DraftScope } from './draft-store.js';
import type { InboxOperation } from './inbox-contract.js';
import { MetaInboxSource, type InboxSource } from './inbox-source.js';
import { inboxScopeKey, inboxSection, questionKey, type InboxItem } from './inbox-state.js';
import { syncInbox } from './inbox-sync.js';
import type { MarketingProfile, ProfileService } from './profiles.js';
import type { MarketingReplies } from './replies.js';
import type { MarketingStore } from './store.js';

export type { InboxSource } from './inbox-source.js';

type UpdateRequest = Extract<InboxOperation, { operation: 'inbox.update' }>;
type IdeaRequest = Extract<InboxOperation, { operation: 'inbox.idea' }>;
type ReplyRequest = z.infer<typeof MarketingReplySchema>;

export interface InboxViewItem extends InboxItem {
  recurring: number;
  suggestedReply?: string;
}

function noAccess() {
  return draftFailure('FORBIDDEN', 'Bạn không có quyền xử lý hộp thư của tài khoản Threads này.');
}

function noItem() {
  return draftFailure('NOT_FOUND', 'Không tìm thấy mục trong hộp thư.');
}

function questionCounts(items: InboxItem[]) {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (item.sensitive || item.category !== 'question' || !item.text) continue;
    const key = questionKey(item.text);
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function suggestReply(item: InboxItem, profile?: MarketingProfile) {
  if (!item.text || item.category !== 'question' || item.sensitive || !profile) return undefined;
  const question = questionKey(item.text);
  if (!question) return undefined;
  const match = profile.content.faq.find((entry) => questionKey(entry.question) === question);
  return match?.answer;
}

export class InboxService {
  private readonly section;
  private readonly drafts;

  constructor(
    store: MarketingStore,
    private readonly accounts: MarketingAccounts,
    private readonly profiles: ProfileService,
    private readonly replies: MarketingReplies,
    private readonly source: InboxSource = new MetaInboxSource(),
    private readonly now = () => new Date()
  ) {
    this.section = inboxSection(store);
    this.drafts = draftSection(store);
  }

  async execute(actor: MarketingActor, request: InboxOperation) {
    switch (request.operation) {
      case 'inbox.list':
        return this.list(actor, request);
      case 'inbox.sync': {
        const account =
          (await this.allowed(actor, request)) &&
          (await this.accounts.listAccounts(actor, request.workspaceId)).find(
            (entry) => entry.accountId === request.accountId
          );
        if (!account) return noAccess();
        return {
          ok: true as const,
          sync: await syncInbox(
            actor,
            request,
            account.username,
            this.accounts,
            this.section,
            this.source
          ),
        };
      }
      case 'inbox.update':
        return this.update(actor, request);
      case 'inbox.idea':
        return this.saveIdea(actor, request);
      case 'inbox.reply':
        return this.sendReply(
          actor,
          { ...request, operation: 'post.reply', threadId: request.itemId },
          true
        );
    }
  }

  async list(actor: MarketingActor, scope: DraftScope) {
    if (!(await this.allowed(actor, scope))) return noAccess();
    const [state, human] = await Promise.all([this.read(scope), this.isHumanOwner(actor, scope)]);
    const storedItems = Object.values(state?.items ?? {}).sort(
      (left, right) =>
        right.timestamp.localeCompare(left.timestamp) || left.id.localeCompare(right.id)
    );
    const visible = human ? storedItems : storedItems.filter((item) => !item.sensitive);
    const counts = questionCounts(visible);
    const items = await this.withSuggestions(scope, visible, counts);
    return { ok: true as const, items, ideas: Object.values(state?.ideas ?? {}) };
  }

  async listUnhandled(actor: MarketingActor, scope: DraftScope) {
    if (!(await this.allowed(actor, scope))) return [];
    const [state, human] = await Promise.all([this.read(scope), this.isHumanOwner(actor, scope)]);
    return Object.values(state?.items ?? {})
      .filter((item) => item.status !== 'resolved' && (human || !item.sensitive))
      .map(({ id, username, sensitive }) => ({ id, username: sensitive ? undefined : username }));
  }

  async listAssignees(actor: MarketingActor, scope: DraftScope) {
    if (!(await this.isHumanOwner(actor, scope))) return [];
    const grants = await this.accounts.listAgents(actor, scope.workspaceId);
    return [
      { id: actor.actorId, name: 'Chủ workspace' },
      ...grants
        .filter(
          (agent) => agent.accountId === scope.accountId && agent.permissions.includes('post.reply')
        )
        .map((agent) => ({ id: agent.actorId, name: agent.name })),
    ];
  }

  async replyThread(actor: MarketingActor, request: ReplyRequest) {
    return this.sendReply(actor, request, false);
  }

  private allowed(actor: MarketingActor, { workspaceId, accountId }: DraftScope) {
    return this.accounts.authorize(actor, workspaceId, accountId, 'post.reply');
  }

  private async isHumanOwner(actor: MarketingActor, { workspaceId }: DraftScope) {
    return actor.channel === 'web' && (await this.accounts.isOwner(actor, workspaceId));
  }

  private async read(scope: DraftScope) {
    return (await this.section.read()).accounts[inboxScopeKey(scope)];
  }

  private async withSuggestions(
    scope: DraftScope,
    items: InboxItem[],
    counts: Map<string, number>
  ): Promise<InboxViewItem[]> {
    if (!counts.size) return items.map((item) => ({ ...item, recurring: 0 }));
    const [profiles, { drafts }] = await Promise.all([
      this.profiles.list(scope.workspaceId),
      this.drafts.read(),
    ]);
    const postProfiles = new Map(
      drafts.flatMap((draft) =>
        draft.status === 'published' &&
        draft.workspaceId === scope.workspaceId &&
        draft.accountId === scope.accountId &&
        draft.profile
          ? [[draft.publication.threadsPostId, draft.profile] as const]
          : []
      )
    );
    const referenced = new Map<string, Promise<MarketingProfile | undefined>>();
    return Promise.all(
      items.map(async (item) => {
        if (item.sensitive || item.category !== 'question' || !item.text)
          return { ...item, recurring: 0 };
        const reference = item.parentPostId ? postProfiles.get(item.parentPostId) : undefined;
        let profile = profiles.length === 1 ? profiles[0] : undefined;
        if (reference) {
          const key = JSON.stringify(reference);
          if (!referenced.has(key))
            referenced.set(
              key,
              this.profiles.get(scope.workspaceId, reference.profileId, reference.profileVersion)
            );
          profile = await referenced.get(key);
        }
        return {
          ...item,
          recurring: counts.get(questionKey(item.text)) ?? 0,
          suggestedReply: suggestReply(item, profile),
        };
      })
    );
  }

  private async update(actor: MarketingActor, request: UpdateRequest) {
    const {
      itemId,
      expectedRevision,
      assigneeId,
      status,
      category,
      flagSensitive,
      reviewSensitive,
    } = request;
    if (!(await this.allowed(actor, request))) return noAccess();

    return this.section.transact(async (state) => {
      if (!(await this.allowed(actor, request))) return noAccess();
      const inbox = state.accounts[inboxScopeKey(request)];
      const item = inbox?.items[itemId];
      if (!item) return noItem();
      const human = await this.isHumanOwner(actor, request);
      if (item.sensitive && !human) return noItem();
      if (item.revision !== expectedRevision) {
        return {
          ok: false as const,
          error: {
            code: 'REVISION_CONFLICT' as const,
            message: 'Mục hộp thư đã thay đổi. Hãy tải lại để xem phiên bản mới.',
            expectedRevision,
            currentRevision: item.revision,
          },
        };
      }
      if ((status === 'assigned' && !assigneeId) || (status === 'new' && assigneeId))
        return draftFailure('INVALID_INPUT', 'Chọn người xử lý phù hợp với trạng thái.');
      if (assigneeId && assigneeId !== actor.actorId) {
        if (
          !human ||
          !(await this.accounts.authorizeActorId(
            assigneeId,
            request.workspaceId,
            request.accountId,
            'post.reply'
          ))
        )
          return noAccess();
      }
      if (flagSensitive && assigneeId && assigneeId !== actor.actorId)
        return draftFailure(
          'INVALID_INPUT',
          'Mục nhạy cảm chỉ có thể giao cho chủ workspace. Chọn "Chủ workspace" hoặc "Chưa giao" trước khi đánh dấu.'
        );
      const sensitive = Boolean(item.sensitive || flagSensitive);
      if (reviewSensitive && (!human || !sensitive || flagSensitive)) return noAccess();
      if (sensitive && assigneeId && (!human || assigneeId !== actor.actorId)) return noAccess();
      const reviewedBy = reviewSensitive ? actor.actorId : item.reviewedBy;
      if (sensitive && status === 'resolved' && !reviewedBy)
        return draftFailure(
          'INVALID_STATE',
          'Chủ workspace cần kiểm tra mục nhạy cảm trước khi hoàn tất.'
        );
      if (flagSensitive && item.text) delete inbox.ideas[JSON.stringify(questionKey(item.text))];
      Object.assign(item, {
        category,
        status,
        sensitive,
        reviewedBy,
        assigneeId: assigneeId ?? undefined,
        revision: item.revision + 1,
      });
      return {
        ok: true as const,
        item: item.sensitive && !human ? { id: item.id, sensitive: true as const } : item,
      };
    });
  }

  private async saveIdea(actor: MarketingActor, request: IdeaRequest) {
    if (!(await this.allowed(actor, request))) return noAccess();
    return this.section.transact(async (state) => {
      if (!(await this.allowed(actor, request))) return noAccess();
      const inbox = state.accounts[inboxScopeKey(request)];
      const item = inbox?.items[request.itemId];
      if (!item || item.sensitive) return noItem();
      const key = item.text ? questionKey(item.text) : '';
      if (
        item.category !== 'question' ||
        !item.text ||
        (questionCounts(Object.values(inbox.items)).get(key) ?? 0) < 2
      )
        return draftFailure(
          'INVALID_STATE',
          'Cần có ít nhất hai câu hỏi giống nhau để lưu thành ý tưởng.'
        );
      const idea = (inbox.ideas[JSON.stringify(key)] ??= {
        id: randomUUID(),
        question: item.text,
        createdAt: this.now().toISOString(),
      });
      return { ok: true as const, idea };
    });
  }

  private async sendReply(actor: MarketingActor, request: ReplyRequest, requireItem: boolean) {
    if (!(await this.allowed(actor, request))) return noAccess();
    let item: InboxItem | undefined;
    try {
      item = await this.checkReplyItem(actor, request, requireItem);
    } catch (error) {
      if (error instanceof MarketingAccessError) return draftFailure(error.code, error.message);
      throw error;
    }
    const inboxReply = item ? (requireItem || !item.replyId ? 'first' : 'retry') : undefined;
    const result = await this.replies.reply(actor, request, {
      inboxReply,
      verifyTarget: async () => {
        await this.checkReplyItem(actor, request, requireItem);
      },
    });
    if (result.ok) {
      await this.section.transact((state) => {
        const current = state.accounts[inboxScopeKey(request)]?.items[request.threadId];
        if (!current || current.replyId) return;
        current.replyId = result.reply.id;
        current.revision += 1;
        if (!current.sensitive || current.reviewedBy) current.status = 'resolved';
      });
    }
    return result;
  }

  private async checkReplyItem(actor: MarketingActor, request: ReplyRequest, requireItem: boolean) {
    const item = (await this.read(request))?.items[request.threadId];
    if ((!item && requireItem) || (item?.sensitive && !(await this.isHumanOwner(actor, request))))
      throw new MarketingAccessError('NOT_FOUND', 'Không tìm thấy mục trong hộp thư.');
    if (item?.sensitive && !item.reviewedBy)
      throw new MarketingAccessError(
        'INVALID_STATE',
        'Chủ workspace cần kiểm tra mục nhạy cảm trước khi gửi phản hồi.'
      );
    if (requireItem && item?.status === 'resolved' && !item.replyId)
      throw new MarketingAccessError('INVALID_STATE', 'Mở lại mục hộp thư để gửi phản hồi.');
    return item;
  }
}
