import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MarketingAccounts,
  createMarketingOAuth,
  emptyMarketingAccounts,
  type MarketingActor,
} from './accounts.js';
import { MarketingStore } from './store.js';

const setupToken = 'test-only-workspace-setup-credential';
const workspaceInput = { name: 'An', timeZone: 'Asia/Ho_Chi_Minh' };

function stateFrom(url: string): string {
  return new URL(url).searchParams.get('state')!;
}

async function mustAuthenticate(
  accounts: MarketingAccounts,
  token: string
): Promise<MarketingActor> {
  const actor = await accounts.authenticate(token);
  if (!actor) throw new Error('Test actor could not authenticate.');
  return actor;
}

describe('marketing workspace and Threads connection', () => {
  let directory: string;
  let accounts: MarketingAccounts;
  let now: number;
  const oauth = {
    authorizationUrl: (state: string) => `https://threads.net/oauth/authorize?state=${state}`,
    complete: vi.fn(async (code: string) => ({
      accessToken: `meta-token-${code}`,
      threadsUserId: code.startsWith('other') ? '2' : '1',
      username: code.startsWith('other') ? 'other' : 'betterwithan',
      expiresIn: 3_600,
    })),
  };
  function makeService() {
    return new MarketingAccounts(
      new MarketingStore(directory).section('accounts', emptyMarketingAccounts),
      { setupToken, oauth, now: () => now }
    );
  }

  async function createWorkspace() {
    const { workspace, credential } = await accounts.setupWorkspace(setupToken, workspaceInput);
    const session = await accounts.createWebSession(credential);
    const owner = await mustAuthenticate(accounts, session);
    return { workspace, credential, session, owner };
  }

  async function startConnection(owner: MarketingActor, workspaceId: string, accountId?: string) {
    return stateFrom(await accounts.beginConnection(owner, workspaceId, accountId));
  }

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'thrd-accounts-'));
    now = Date.parse('2026-12-09T12:00:00Z');
    oauth.complete.mockClear();
    accounts = makeService();
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('requires the setup credential and persists private browser identity and connected accounts', async () => {
    await expect(accounts.setupWorkspace('wrong', workspaceInput)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    const { workspace, credential, session, owner } = await createWorkspace();
    await expect(
      accounts.beginConnection(await mustAuthenticate(accounts, credential), workspace.id)
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    const state = await startConnection(owner, workspace.id);
    const account = await accounts.completeConnection(owner, state, 'first');
    const reopened = makeService();
    expect(await reopened.listWorkspaces(await mustAuthenticate(reopened, session))).toEqual([
      workspace,
    ]);
    expect(await reopened.listAccounts(owner, workspace.id)).toEqual([
      {
        workspaceId: workspace.id,
        accountId: account.accountId,
        threadsUserId: '1',
        username: 'betterwithan',
        expiresAt: '2026-12-09T13:00:00.000Z',
        connectionStatus: 'connected',
      },
    ]);
    const stored = await readFile(join(directory, 'accounts.json'), 'utf8');
    for (const secret of [credential, session, state]) expect(stored).not.toContain(secret);
    expect(account).not.toHaveProperty('accessToken');
  });

  it('binds OAuth to a live browser session, workspace, and single callback', async () => {
    const { workspace, credential, session, owner } = await createWorkspace();
    const otherBrowser = await mustAuthenticate(
      accounts,
      await accounts.createWebSession(credential)
    );
    const state = await startConnection(owner, workspace.id);
    await expect(accounts.completeConnection(otherBrowser, state, 'first')).rejects.toMatchObject({
      code: 'INVALID_STATE',
    });
    expect(oauth.complete).not.toHaveBeenCalled();
    const results = await Promise.allSettled([
      accounts.completeConnection(owner, state, 'first'),
      accounts.completeConnection(owner, state, 'first'),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(oauth.complete).toHaveBeenCalledTimes(1);
    const expired = await startConnection(owner, workspace.id);
    now += 11 * 60 * 1000;
    await expect(accounts.completeConnection(owner, expired, 'first')).rejects.toMatchObject({
      code: 'INVALID_STATE',
    });
    const loggedOut = await startConnection(owner, workspace.id);
    await accounts.endWebSession(session);
    await expect(accounts.authenticate(session)).resolves.toBeNull();
    await expect(accounts.completeConnection(owner, loggedOut, 'first')).rejects.toMatchObject({
      code: 'INVALID_STATE',
    });
    expect(oauth.complete).toHaveBeenCalledTimes(1);
  });

  it('restricts default agents to drafting on one account and honors permission changes and revocation', async () => {
    const { workspace, owner } = await createWorkspace();
    const anotherWorkspace = await createWorkspace();
    const first = await accounts.completeConnection(
      owner,
      await startConnection(owner, workspace.id),
      'first'
    );
    const second = await accounts.completeConnection(
      owner,
      await startConnection(owner, workspace.id),
      'other'
    );
    const other = await accounts.completeConnection(
      anotherWorkspace.owner,
      await startConnection(anotherWorkspace.owner, anotherWorkspace.workspace.id),
      'first'
    );
    const agent = await accounts.createAgent(owner, workspace.id, first.accountId, 'Trợ lý');
    const actor = await mustAuthenticate(accounts, agent.credential);
    const allowed = ['draft.read', 'draft.create', 'draft.edit'] as const;
    const restricted = ['draft.approve', 'draft.schedule', 'post.publish', 'post.reply'] as const;
    for (const permission of allowed) {
      expect(await accounts.authorize(actor, workspace.id, first.accountId, permission)).toBe(true);
    }
    for (const permission of restricted) {
      expect(await accounts.authorize(actor, workspace.id, first.accountId, permission)).toBe(
        false
      );
    }
    expect(
      await accounts.authorizeActorId(actor.actorId, workspace.id, second.accountId, 'draft.read')
    ).toBe(false);
    expect(
      await accounts.authorizeActorId(
        actor.actorId,
        anotherWorkspace.workspace.id,
        other.accountId,
        'draft.create'
      )
    ).toBe(false);
    expect(await accounts.listAccounts(actor, workspace.id)).toEqual([first]);
    await expect(accounts.listAccounts(actor, anotherWorkspace.workspace.id)).rejects.toMatchObject(
      { code: 'FORBIDDEN' }
    );
    await expect(accounts.createWebSession(agent.credential)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    await expect(
      accounts.setAgentPermissions(actor, workspace.id, agent.actorId, ['post.publish'])
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await accounts.setAgentPermissions(owner, workspace.id, agent.actorId, ['post.publish']);
    expect(await accounts.getPublishingCredentials(actor, workspace.id, first.accountId)).toEqual({
      userId: '1',
      accessToken: 'meta-token-first',
    });
    await accounts.revokeAgent(owner, workspace.id, agent.actorId);
    expect(await accounts.authenticate(agent.credential)).toBeNull();
    expect(
      await accounts.authorizeActorId(actor.actorId, workspace.id, first.accountId, 'post.publish')
    ).toBe(false);
    await expect(
      accounts.getPublishingCredentials(actor, workspace.id, first.accountId)
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('requires reconnection after expiry or Meta revocation and preserves the selected account', async () => {
    const { workspace, owner } = await createWorkspace();
    const account = await accounts.completeConnection(
      owner,
      await startConnection(owner, workspace.id),
      'first'
    );
    await accounts.markPublishingCredentialsInvalid(workspace.id, account.accountId, 'stale-token');
    expect((await accounts.listAccounts(owner, workspace.id))[0].connectionStatus).toBe(
      'connected'
    );
    await accounts.markPublishingCredentialsInvalid(
      workspace.id,
      account.accountId,
      'meta-token-first'
    );
    expect((await accounts.listAccounts(owner, workspace.id))[0].connectionStatus).toBe(
      'reconnect'
    );
    await expect(
      accounts.getPublishingCredentials(owner, workspace.id, account.accountId)
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });
    const wrongAccount = await startConnection(owner, workspace.id, account.accountId);
    await expect(accounts.completeConnection(owner, wrongAccount, 'other')).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    const state = await startConnection(owner, workspace.id, account.accountId);
    const reconnected = await accounts.completeConnection(owner, state, 'reconnected');
    expect(reconnected).toMatchObject({
      accountId: account.accountId,
      connectionStatus: 'connected',
    });
    expect(await accounts.listAccounts(owner, workspace.id)).toEqual([reconnected]);
    now += 61 * 60 * 1000;
    expect((await accounts.listAccounts(owner, workspace.id))[0].connectionStatus).toBe(
      'reconnect'
    );
    await expect(
      accounts.getPublishingCredentials(owner, workspace.id, account.accountId)
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });
  });

  it('constructs HTTPS OAuth requests with the scopes required for publishing', () => {
    const config = {
      appId: 'app',
      appSecret: 'private',
      redirectUri: 'https://market.example/oauth/callback',
    };
    const url = new URL(createMarketingOAuth(config).authorizationUrl('state'));
    expect(url.searchParams.get('redirect_uri')).toBe(config.redirectUri);
    expect(url.searchParams.get('state')).toBe('state');
    expect(url.searchParams.get('scope')).toBe('threads_basic,threads_content_publish');
    expect(url.searchParams.has('client_secret')).toBe(false);
    expect(() =>
      createMarketingOAuth({ ...config, redirectUri: 'http://market.example/callback' })
    ).toThrow('HTTPS');
  });
});
