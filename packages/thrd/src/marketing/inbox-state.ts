import type { z } from 'zod';
import type { DraftScope } from './draft-store.js';
import type { inboxCategory, inboxStatus } from './inbox-contract.js';
import type { InboxRemoteItem } from './inbox-source.js';
import type { MarketingStore } from './store.js';

export type InboxKind = 'reply' | 'mention';

export interface InboxItem extends InboxRemoteItem {
  kinds: InboxKind[];
  parentPostId?: string;
  status: z.infer<typeof inboxStatus>;
  category: z.infer<typeof inboxCategory>;
  sensitive: boolean;
  reviewedBy?: string;
  assigneeId?: string;
  replyId?: string;
  revision: number;
}

export interface InboxIdea {
  id: string;
  question: string;
  createdAt: string;
}

export interface MentionProgress {
  revision: number;
  cursor?: string;
}

export interface ReplyProgress {
  revision: number;
  postCursor?: string;
  batch?: { postIds: string[]; nextPosts?: string; replyCursor?: string };
}

export interface InboxAccountState {
  items: Record<string, InboxItem>;
  ideas: Record<string, InboxIdea>;
  mentions: MentionProgress;
  replies: ReplyProgress;
}

export function inboxSection(store: MarketingStore) {
  return store.section<{ accounts: Record<string, InboxAccountState> }>('inbox', () => ({
    accounts: {},
  }));
}

export function inboxScopeKey({ workspaceId, accountId }: DraftScope): string {
  return JSON.stringify([workspaceId, accountId]);
}

export function emptyInbox(): InboxAccountState {
  return { items: {}, ideas: {}, mentions: { revision: 0 }, replies: { revision: 0 } };
}

export function questionKey(value: string) {
  return value
    .toLowerCase()
    .normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
}

const sensitivePattern =
  /\b(?:suicid(?:e|al)|self[ -]?harm|kill myself|want to die|sexual assault|domestic violence|panic attacks?|depression|abuse|trauma)\b|(?:tự (?:tử|sát|hại)|muốn chết|làm (?:đau|hại) bản thân|kết thúc (?:cuộc đời|mạng sống)|xâm hại|bạo (?:hành|lực gia đình)|trầm cảm|tổn thương tâm lý|hoảng loạn)/iu;
const questionWords =
  /^(?:how |what |where |when |why |who |can |does |is |are |do |ai |sao |khi nào |ở đâu |tại sao |cách nào |làm sao |làm thế nào )/iu;

export function importInboxItem(
  state: InboxAccountState,
  remote: InboxRemoteItem,
  kind: InboxKind,
  parentPostId?: string
): boolean {
  const previous = state.items[remote.id];
  const text = remote.text?.normalize('NFC') ?? previous?.text;
  const sensitive = Boolean(previous?.sensitive || (text && sensitivePattern.test(text)));
  if (previous) {
    const username = remote.username ?? previous.username;
    const permalink = remote.permalink ?? previous.permalink;
    const kinds = previous.kinds.includes(kind) ? previous.kinds : [...previous.kinds, kind];
    const parent = previous.parentPostId ?? parentPostId;
    const textChanged = text !== previous.text;
    const needsReview = sensitive && textChanged;
    const changed =
      textChanged ||
      username !== previous.username ||
      permalink !== previous.permalink ||
      remote.timestamp !== previous.timestamp ||
      kinds !== previous.kinds ||
      parent !== previous.parentPostId;
    if (changed)
      state.items[previous.id] = {
        ...previous,
        text,
        username,
        permalink,
        timestamp: remote.timestamp,
        sensitive,
        reviewedBy: needsReview ? undefined : previous.reviewedBy,
        status: needsReview ? 'new' : previous.status,
        kinds,
        parentPostId: parent,
        revision: previous.revision + 1,
      };
    return false;
  }
  state.items[remote.id] = {
    ...remote,
    text,
    kinds: [kind],
    parentPostId,
    status: 'new',
    category: text && (/[?？]/u.test(text) || questionWords.test(text)) ? 'question' : 'other',
    sensitive,
    revision: 1,
  };
  return true;
}
