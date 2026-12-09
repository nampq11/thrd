import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MarketingAccounts, emptyMarketingAccounts, type MarketingActor } from './accounts.js';
import { InboxSourceError, MetaInboxSource, type InboxSource } from './inbox-source.js';
import { InboxService } from './inbox.js';
import { ProfileService, reviewProfile } from './profiles.js';
import { MarketingReplies } from './replies.js';
import type { ThreadsPublisher } from './scheduler.js';
import { MarketingStore } from './store.js';

const setupToken = 'inbox-test-setup-token-at-least-32';
const timestamp = '2026-12-09T01:15:00.000Z';

function entry(id: string, text = 'Khi nào có ưu đãi?') {
  return { id, text, timestamp, username: `reader_${id}` };
}

function sourceWithMentions(...items: ReturnType<typeof entry>[]): InboxSource {
  return {
    mentions: async () => ({ items }),
    posts: async () => ({ items: [] }),
    replies: async () => ({ items: [] }),
  };
}

describe('marketing inbox', () => {
  let directory: string;
  let store: MarketingStore;
  let accounts: MarketingAccounts;
  let profiles: ProfileService;
  let replies: MarketingReplies;
  const publish = vi.fn(async () => '912');
  const createReplyContainer = vi.fn(async () => '810');
  const publisher: ThreadsPublisher = {
    hasQuota: async () => true,
    createContainer: async () => '810',
    createReplyContainer,
    getContainerStatus: async () => 'FINISHED',
    publish,
    getPublication: async () => ({
      threadsPostId: '110',
      permalink: 'https://www.threads.com/@an/post/110',
      publishedAt: timestamp,
    }),
    reconcile: async () => ({ status: 'unknown' }),
  };

  async function connect(
    owner: MarketingActor,
    workspaceId: string,
    code: string,
    accountId?: string
  ) {
    const url = await accounts.beginConnection(owner, workspaceId, accountId);
    const state = new URL(url).searchParams.get('state');
    if (!state) throw new Error('Missing OAuth state');
    return accounts.completeConnection(owner, state, code);
  }

  async function auth(token: string) {
    const actor = await accounts.authenticate(token);
    if (!actor) throw new Error('Missing authenticated actor');
    return actor;
  }

  async function workspace(name = 'An') {
    const setup = await accounts.setupWorkspace(setupToken, { name, timeZone: 'Asia/Ho_Chi_Minh' });
    const owner = await auth(await accounts.createWebSession(setup.credential));
    const account = await connect(owner, setup.workspace.id, 'initial');
    const { workspaceId, accountId } = account;
    return { owner, account, scope: { workspaceId, accountId } };
  }

  function service(source: InboxSource) {
    return new InboxService(store, accounts, profiles, replies, source);
  }

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'thrd-inbox-'));
    store = new MarketingStore(directory);
    accounts = new MarketingAccounts(store.section('accounts', emptyMarketingAccounts), {
      setupToken,
      oauth: {
        authorizationUrl: (state) => `https://threads.net/oauth/authorize?state=${state}`,
        complete: async (code) => ({
          accessToken: `meta-token-${code}`,
          threadsUserId: '700',
          username: 'an',
          expiresIn: 3600,
        }),
      },
    });
    profiles = new ProfileService(store);
    replies = new MarketingReplies(store, accounts, publisher);
    createReplyContainer.mockClear();
    publish.mockClear();
  });

  afterEach(async () => {
    await rm(directory, { force: true, recursive: true });
  });

  it('persists both page checkpoints, resumes after reconnect, and dedupes across reply and mention streams', async () => {
    const { owner, scope } = await workspace();
    const source: InboxSource = {
      mentions: vi.fn(async (credentials, after) => {
        if (!after) return { items: [entry('200')], next: 'mentions-after' };
        if (credentials.accessToken === 'meta-token-initial')
          throw new InboxSourceError('permission');
        return { items: [entry('201')] };
      }),
      posts: vi.fn(async () => ({ items: ['110'] })),
      replies: vi.fn(async (_credentials, _postId, after) =>
        after
          ? { items: [entry('202'), { ...entry('203'), username: 'An' }] }
          : { items: [entry('200')], next: 'replies-after' }
      ),
    };
    const first = service(source);
    expect(await first.execute(owner, { operation: 'inbox.sync', ...scope })).toMatchObject({
      ok: true,
      sync: { mentions: { status: 'permission' }, replies: { status: 'more' } },
    });
    const firstItems = await first.list(owner, scope);
    if (!firstItems.ok) throw new Error('Expected inbox items');
    expect(firstItems.items).toMatchObject([{ id: '200', parentPostId: '110' }]);
    expect(firstItems.items[0].kinds.sort()).toEqual(['mention', 'reply']);
    const previous = firstItems.items[0];
    expect(
      await first.execute(owner, {
        ...scope,
        itemId: previous.id,
        operation: 'inbox.update',
        expectedRevision: previous.revision,
        status: 'resolved',
        category: 'feedback',
        assigneeId: null,
      })
    ).toMatchObject({ ok: true });

    await accounts.markPublishingCredentialsInvalid(
      scope.workspaceId,
      scope.accountId,
      'meta-token-initial'
    );
    expect(await first.execute(owner, { operation: 'inbox.sync', ...scope })).toMatchObject({
      sync: { mentions: { status: 'reconnect' }, replies: { status: 'reconnect' } },
    });
    await connect(owner, scope.workspaceId, 'new', scope.accountId);
    const reopened = service(source);
    expect(await reopened.execute(owner, { operation: 'inbox.sync', ...scope })).toMatchObject({
      sync: { mentions: { status: 'complete' }, replies: { status: 'complete' } },
    });
    expect(source.mentions).toHaveBeenLastCalledWith(
      { userId: '700', accessToken: 'meta-token-new' },
      'mentions-after'
    );
    expect(source.replies).toHaveBeenLastCalledWith(
      { userId: '700', accessToken: 'meta-token-new' },
      '110',
      'replies-after'
    );
    expect(await reopened.list(owner, scope)).toMatchObject({
      items: [
        { id: '200', status: 'resolved', category: 'feedback' },
        { id: '201' },
        { id: '202' },
      ],
    });
    expect(await reopened.listUnhandled(owner, scope)).toEqual([
      { id: '201', username: 'reader_201' },
      { id: '202', username: 'reader_202' },
    ]);
    await reopened.execute(owner, { operation: 'inbox.sync', ...scope });
    expect(await reopened.list(owner, scope)).toMatchObject({
      items: [{ id: '200', revision: previous.revision + 1 }, { id: '201' }, { id: '202' }],
    });
  });

  it('isolates workspaces and keeps sensitive disclosures private until a browser owner reviews them', async () => {
    const { owner, scope } = await workspace();
    const other = await workspace('Workspace khác');
    const sensitive = entry('301', 'Mình đã nghĩ đến việc tự tử.');
    const inbox = service(sourceWithMentions(sensitive, entry('302')));
    const denied = await accounts.createAgent(
      owner,
      scope.workspaceId,
      scope.accountId,
      'Đọc nháp'
    );
    const agent = await accounts.createAgent(
      owner,
      scope.workspaceId,
      scope.accountId,
      'Trực hộp thư',
      ['post.reply']
    );
    const agentActor = await auth(agent.credential);

    await inbox.execute(owner, { ...scope, operation: 'inbox.sync' });
    expect(await inbox.list(await auth(denied.credential), scope)).toMatchObject({
      error: { code: 'FORBIDDEN' },
    });
    expect(await inbox.list(agentActor, other.scope)).toMatchObject({
      error: { code: 'FORBIDDEN' },
    });
    expect(await inbox.list(other.owner, other.scope)).toMatchObject({ ok: true, items: [] });
    expect(await inbox.list(agentActor, scope)).toMatchObject({ ok: true, items: [{ id: '302' }] });
    const reply = {
      ...scope,
      operation: 'post.reply' as const,
      threadId: sensitive.id,
      idempotencyKey: 'sensitive-reply',
      text: 'Cảm ơn bạn đã chia sẻ.',
    };
    expect(await inbox.replyThread(agentActor, reply)).toMatchObject({
      error: { code: 'NOT_FOUND' },
    });
    expect(await inbox.replyThread(owner, reply)).toMatchObject({
      error: { code: 'INVALID_STATE' },
    });
    expect(createReplyContainer).not.toHaveBeenCalled();

    const request = {
      ...scope,
      operation: 'inbox.update' as const,
      itemId: sensitive.id,
      expectedRevision: 1,
      status: 'assigned' as const,
      category: 'other' as const,
      assigneeId: owner.actorId,
      reviewSensitive: true as const,
    };
    expect(await inbox.execute(owner, request)).toMatchObject({ ok: true });
    expect(await inbox.execute(owner, request)).toMatchObject({
      error: { code: 'REVISION_CONFLICT' },
    });
    expect(await inbox.replyThread(agentActor, reply)).toMatchObject({
      error: { code: 'NOT_FOUND' },
    });
    expect(await inbox.replyThread(owner, reply)).toMatchObject({ ok: true });
    expect(createReplyContainer).toHaveBeenCalledTimes(1);
    expect(await inbox.listUnhandled(owner, scope)).toEqual([
      { id: '302', username: 'reader_302' },
    ]);
  });

  it('proposes a confirmed FAQ answer, assigns only an authorized handler and saves recurring ideas once', async () => {
    const { owner, scope } = await workspace();
    const question = 'constructor?';
    const profile = reviewProfile('https://betterwithan.com');
    await profiles.confirm(scope.workspaceId, owner.actorId, {
      confirmed: true,
      content: { ...profile, faq: [{ question, answer: 'Câu trả lời đã duyệt.' }] },
    });
    const agent = await accounts.createAgent(
      owner,
      scope.workspaceId,
      scope.accountId,
      'Người xử lý',
      ['post.reply']
    );
    const inbox = service(
      sourceWithMentions(entry('410', question), entry('411', 'Constructor ?'))
    );
    await inbox.execute(owner, { ...scope, operation: 'inbox.sync' });
    expect(await inbox.list(owner, scope)).toMatchObject({
      items: [{ suggestedReply: 'Câu trả lời đã duyệt.', recurring: 2 }, { recurring: 2 }],
    });
    const update = {
      ...scope,
      operation: 'inbox.update' as const,
      itemId: '410',
      expectedRevision: 1,
      category: 'question' as const,
      status: 'assigned' as const,
      assigneeId: agent.actorId,
    };
    expect(await inbox.execute(owner, { ...update, assigneeId: 'wrong-actor' })).toMatchObject({
      error: { code: 'FORBIDDEN' },
    });
    expect(await inbox.execute(owner, update)).toMatchObject({
      ok: true,
      item: { assigneeId: agent.actorId },
    });
    const idea = await inbox.execute(owner, { ...scope, operation: 'inbox.idea', itemId: '410' });
    expect(idea).toMatchObject({ ok: true, idea: { question } });
    expect(
      await inbox.execute(await auth(agent.credential), {
        ...scope,
        operation: 'inbox.idea',
        itemId: '411',
      })
    ).toEqual(idea);
    expect(await inbox.list(owner, scope)).toMatchObject({ ideas: [{ question }] });
  });

  it('dedupes the first concurrent inbox reply across actors while preserving legacy idempotency and followups', async () => {
    const { owner, scope } = await workspace();
    const agent = await accounts.createAgent(
      owner,
      scope.workspaceId,
      scope.accountId,
      'Người xử lý',
      ['post.reply']
    );
    const agentActor = await auth(agent.credential);
    const inbox = service(sourceWithMentions(entry('501'), entry('502')));
    await inbox.execute(owner, { ...scope, operation: 'inbox.sync' });
    const request = { ...scope, idempotencyKey: 'first-reply', text: 'Cảm ơn bạn!' };
    let containerStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      containerStarted = resolve;
    });
    let releaseContainer!: () => void;
    const blocked = new Promise<void>((resolve) => {
      releaseContainer = resolve;
    });
    createReplyContainer.mockImplementationOnce(async () => {
      containerStarted();
      await blocked;
      return '810';
    });
    const sending = inbox.replyThread(agentActor, {
      ...request,
      operation: 'post.reply',
      threadId: '501',
    });
    const retry = {
      ...request,
      operation: 'post.reply' as const,
      threadId: '501',
      idempotencyKey: 'owner-retry',
    };
    await started;
    try {
      expect(await inbox.replyThread(owner, retry)).toMatchObject({
        error: { code: 'INVALID_STATE' },
      });
    } finally {
      releaseContainer();
    }
    const first = await sending;
    expect(first).toMatchObject({ ok: true });
    expect(await inbox.replyThread(owner, retry)).toEqual(first);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(
      await inbox.replyThread(agentActor, { ...request, operation: 'post.reply', threadId: '502' })
    ).toMatchObject({
      error: { code: 'IDEMPOTENCY_CONFLICT' },
    });
    await inbox.replyThread(agentActor, {
      ...request,
      operation: 'post.reply',
      threadId: '501',
      idempotencyKey: 'followup',
      text: 'Mình bổ sung một chi tiết.',
    });
    expect(publish).toHaveBeenCalledTimes(2);
    // A fresh `inbox.reply` on an item that already has a reply is not a key conflict.
    expect(
      await inbox.execute(agentActor, {
        ...scope,
        operation: 'inbox.reply',
        itemId: '501',
        idempotencyKey: 'inbox-followup',
        text: 'Mình bổ sung một chi tiết nữa.',
      })
    ).toMatchObject({
      error: { code: 'INVALID_STATE', message: expect.stringContaining('post.reply') },
    });
    expect(publish).toHaveBeenCalledTimes(2);
    expect(await inbox.listUnhandled(owner, scope)).toEqual([
      { id: '502', username: 'reader_502' },
    ]);
  });

  it('keeps a newly sensitive item with the workspace owner instead of refusing the owner', async () => {
    const { owner, scope } = await workspace();
    const agent = await accounts.createAgent(
      owner,
      scope.workspaceId,
      scope.accountId,
      'Người xử lý',
      ['post.reply']
    );
    const inbox = service(sourceWithMentions(entry('601')));
    await inbox.execute(owner, { ...scope, operation: 'inbox.sync' });
    const update = {
      ...scope,
      operation: 'inbox.update' as const,
      itemId: '601',
      status: 'assigned' as const,
      category: 'other' as const,
      assigneeId: agent.actorId,
    };
    const agentActor = await auth(agent.credential);
    expect(await inbox.execute(owner, { ...update, expectedRevision: 1 })).toMatchObject({
      ok: true,
      item: { assigneeId: agent.actorId },
    });
    // Flagging while an agent is still assigned is a correctable input error, not "no access".
    expect(
      await inbox.execute(owner, { ...update, expectedRevision: 2, flagSensitive: true })
    ).toMatchObject({
      error: { code: 'INVALID_INPUT', message: expect.stringContaining('chủ workspace') },
    });
    expect(await inbox.list(owner, scope)).toMatchObject({
      items: [{ id: '601', sensitive: false, assigneeId: agent.actorId }],
    });
    // Unassigning in the same request lets the owner flag it.
    expect(
      await inbox.execute(owner, {
        ...update,
        expectedRevision: 2,
        status: 'new',
        assigneeId: null,
        flagSensitive: true,
      })
    ).toMatchObject({ ok: true, item: { sensitive: true, status: 'new' } });
    // Once sensitive, only the owner may take it.
    expect(
      await inbox.execute(owner, {
        ...update,
        status: 'assigned',
        expectedRevision: 3,
      })
    ).toMatchObject({ error: { code: 'FORBIDDEN' } });
    expect(
      await inbox.execute(owner, { ...update, expectedRevision: 3, assigneeId: owner.actorId })
    ).toMatchObject({ ok: true, item: { sensitive: true, assigneeId: owner.actorId } });
    expect(await inbox.list(agentActor, scope)).toMatchObject({
      ok: true,
      items: [],
    });
    expect(await inbox.list(owner, scope)).toMatchObject({
      items: [{ id: '601', sensitive: true, assigneeId: owner.actorId }],
    });
  });
});

it('keeps the Meta request on its fixed host and forwards only the opaque cursor', async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({
      data: [{ ...entry('101'), permalink: 'https://example.com/phish' }],
      paging: { next: 'https://example.com/untrusted', cursors: { after: 'opaque+cursor' } },
    })
  );
  const source = new MetaInboxSource(fetcher);
  const credentials = { userId: '9', accessToken: 'secret' };
  const page = await source.mentions(credentials, 'previous+cursor');
  expect(page.next).toBe('opaque+cursor');
  expect(page.items[0].permalink).toBeUndefined();
  const [url, options] = fetcher.mock.calls[0];
  if (!(url instanceof URL)) throw new Error('Expected Meta URL');
  expect(url.origin).toBe('https://graph.threads.net');
  expect(url.pathname).toBe('/v1.0/9/mentions');
  expect(url.searchParams.get('after')).toBe('previous+cursor');
  expect(url.searchParams.has('access_token')).toBe(false);
  expect(options).toMatchObject({ redirect: 'error', headers: { Authorization: 'Bearer secret' } });
});
