import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { ThreadsOAuth, type OAuthConfig } from '../auth/oauth.js';
import { ThreadsClient } from '../client/threads-client.js';
import {
  MarketingAccountPermissionSchema,
  MarketingAccountSchema,
  MarketingWorkspaceSchema,
  type MarketingAccount,
  type MarketingWorkspace,
} from '../types/marketing.js';
import type { StoreSection } from './store.js';

export type MarketingPermission = (typeof MarketingAccountPermissionSchema.options)[number];
export type MarketingActor = Readonly<{
  actorId: string;
  channel: 'web' | 'bearer';
  sessionDigest: string;
}>;

const defaultPermissions: MarketingPermission[] = ['draft.read', 'draft.create', 'draft.edit'];
const publishingScopes = ['threads_basic', 'threads_content_publish'];
const replyScopes = ['threads_read_replies', 'threads_manage_replies'];
const webSessionLifetime = 12 * 60 * 60 * 1000;
const oauthStateLifetime = 10 * 60 * 1000;

type AccessCode = 'UNAUTHENTICATED' | 'FORBIDDEN' | 'NOT_FOUND' | 'INVALID_INPUT' | 'INVALID_STATE';

export class MarketingAccessError extends Error {
  constructor(
    readonly code: AccessCode,
    message: string
  ) {
    super(message);
  }
}

interface WorkspaceOwner {
  actorId: string;
  workspaceId: string;
  credentialDigest: string;
}

interface AgentGrant {
  actorId: string;
  workspaceId: string;
  accountId: string;
  name: string;
  credentialDigest: string;
  permissions: MarketingPermission[];
}

interface WebSession {
  actorId: string;
  digest: string;
  expiresAt: number;
}

interface PendingConnection {
  digest: string;
  sessionDigest: string;
  workspaceId: string;
  accountId?: string;
  expiresAt: number;
  exchanging: boolean;
}

interface ConnectedAccount extends MarketingAccount {
  accessToken: string;
  expiresAt: number;
  needsReconnect?: boolean;
}

export interface MarketingAccountsState {
  workspaces: MarketingWorkspace[];
  owners: WorkspaceOwner[];
  agents: AgentGrant[];
  sessions: WebSession[];
  connections: PendingConnection[];
  accounts: ConnectedAccount[];
}

export function emptyMarketingAccounts(): MarketingAccountsState {
  return { workspaces: [], owners: [], agents: [], sessions: [], connections: [], accounts: [] };
}

export interface MarketingThreadsOAuth {
  authorizationUrl(state: string): string;
  complete(code: string): Promise<{
    accessToken: string;
    threadsUserId: string;
    username: string;
    expiresIn: number;
  }>;
}

export function createMarketingOAuth(
  config: OAuthConfig,
  { includeReplyScopes = false, includeMentionScope = false, includeInsightsScope = false } = {}
): MarketingThreadsOAuth {
  const redirect = new URL(config.redirectUri);
  if (redirect.protocol !== 'https:' || redirect.username || redirect.password || redirect.hash) {
    throw new Error('The marketing OAuth callback must be an HTTPS URL.');
  }

  const oauth = new ThreadsOAuth(config);
  const scopes = [...publishingScopes];
  if (includeReplyScopes) scopes.push(...replyScopes);
  if (includeMentionScope) scopes.push('threads_manage_mentions');
  if (includeInsightsScope) scopes.push('threads_manage_insights');
  return {
    authorizationUrl: (state) => oauth.getAuthorizationUrl(scopes, state),
    async complete(code) {
      const result = await oauth.completeOAuthFlow(code);
      const client = new ThreadsClient({ accessToken: result.accessToken, userId: result.userId });
      const profile = await client.getProfile(['id', 'username']);
      if (profile.id !== result.userId || !profile.username) {
        throw new Error('Meta did not return the connected Threads profile.');
      }
      return {
        accessToken: result.accessToken,
        threadsUserId: result.userId,
        username: profile.username,
        expiresIn: result.expiresIn,
      };
    },
  };
}

export interface MarketingConnectedAccount extends MarketingAccount {
  expiresAt: string;
  connectionStatus: 'connected' | 'reconnect';
}

export type MarketingAgent = Omit<AgentGrant, 'credentialDigest'>;

function digest(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function uniqueToken(kind: 'owner' | 'agent' | 'web' | 'state'): string {
  return `thrd_${kind}_${randomBytes(32).toString('base64url')}`;
}

function publicAccount(account: ConnectedAccount, now: number): MarketingConnectedAccount {
  return {
    workspaceId: account.workspaceId,
    accountId: account.accountId,
    threadsUserId: account.threadsUserId,
    username: account.username,
    expiresAt: new Date(account.expiresAt).toISOString(),
    connectionStatus:
      account.needsReconnect || account.expiresAt <= now ? 'reconnect' : 'connected',
  };
}

function publicAgent(agent: AgentGrant): MarketingAgent {
  const { actorId, workspaceId, accountId, name, permissions } = agent;
  return { actorId, workspaceId, accountId, name, permissions: [...permissions] };
}

function activeOwner(state: MarketingAccountsState, actor: MarketingActor, now: number) {
  return state.owners.find(
    (owner) =>
      owner.actorId === actor.actorId &&
      (actor.channel === 'bearer'
        ? owner.credentialDigest === actor.sessionDigest
        : state.sessions.some(
            (session) =>
              session.digest === actor.sessionDigest &&
              session.actorId === actor.actorId &&
              session.expiresAt > now
          ))
  );
}

function activeAgent(state: MarketingAccountsState, actor: MarketingActor) {
  if (actor.channel !== 'bearer') return undefined;
  return state.agents.find(
    (agent) => agent.actorId === actor.actorId && agent.credentialDigest === actor.sessionDigest
  );
}

function findAccount(state: MarketingAccountsState, workspaceId: string, accountId: string) {
  return state.accounts.find(
    (account) => account.workspaceId === workspaceId && account.accountId === accountId
  );
}

export class MarketingAccounts {
  private readonly now: () => number;

  constructor(
    private readonly store: StoreSection<MarketingAccountsState>,
    private readonly options: {
      setupToken: string;
      oauth?: MarketingThreadsOAuth;
      now?: () => number;
    }
  ) {
    if (options.setupToken.length < 32)
      throw new Error('The marketing setup token must have at least 32 characters.');
    this.now = options.now ?? Date.now;
  }

  async setupWorkspace(setupToken: string, input: { name: string; timeZone: string }) {
    if (
      !timingSafeEqual(
        Buffer.from(digest(setupToken), 'hex'),
        Buffer.from(digest(this.options.setupToken), 'hex')
      )
    ) {
      throw new MarketingAccessError('UNAUTHENTICATED', 'Mã thiết lập không hợp lệ.');
    }
    const workspace = MarketingWorkspaceSchema.safeParse({ ...input, id: randomUUID() });
    if (!workspace.success)
      throw new MarketingAccessError('INVALID_INPUT', 'Cần tên workspace và múi giờ IANA hợp lệ.');
    const credential = uniqueToken('owner');
    await this.store.transact((state) => {
      state.workspaces.push(workspace.data);
      state.owners.push({
        actorId: randomUUID(),
        workspaceId: workspace.data.id,
        credentialDigest: digest(credential),
      });
    });
    return { workspace: workspace.data, credential };
  }

  async createWebSession(credential: string): Promise<string> {
    const ownerDigest = digest(credential);
    const token = uniqueToken('web');
    return this.store.transact((state) => {
      const owner = state.owners.find((entry) => entry.credentialDigest === ownerDigest);
      if (!owner) throw new MarketingAccessError('UNAUTHENTICATED', 'Mã đăng nhập không hợp lệ.');
      const now = this.now();
      state.sessions = state.sessions.filter((session) => session.expiresAt > now);
      state.sessions.push({
        actorId: owner.actorId,
        digest: digest(token),
        expiresAt: now + webSessionLifetime,
      });
      return token;
    });
  }

  async endWebSession(token: string): Promise<void> {
    const tokenDigest = digest(token);
    await this.store.transact((state) => {
      state.sessions = state.sessions.filter((session) => session.digest !== tokenDigest);
      state.connections = state.connections.filter(
        (connection) => connection.sessionDigest !== tokenDigest
      );
    });
  }

  async authenticate(token: string | undefined): Promise<MarketingActor | null> {
    if (!token || !/^thrd_(owner|agent|web)_[\w-]{43}$/.test(token)) return null;
    const sessionDigest = digest(token);
    return this.read((state) => {
      if (token.startsWith('thrd_web_')) {
        const session = state.sessions.find(
          (entry) => entry.digest === sessionDigest && entry.expiresAt > this.now()
        );
        return session ? { actorId: session.actorId, sessionDigest, channel: 'web' } : null;
      }
      const actor = [...state.owners, ...state.agents].find(
        (entry) => entry.credentialDigest === sessionDigest
      );
      return actor ? { actorId: actor.actorId, sessionDigest, channel: 'bearer' } : null;
    });
  }

  async agentScope(
    actor: MarketingActor
  ): Promise<{ workspaceId: string; accountId: string } | null> {
    return this.read((state) => {
      const agent = activeAgent(state, actor);
      return agent ? { workspaceId: agent.workspaceId, accountId: agent.accountId } : null;
    });
  }

  async isPublisher(actor: MarketingActor): Promise<boolean> {
    return this.read(
      (state) => activeAgent(state, actor)?.permissions.includes('post.publish') ?? false
    );
  }

  async listWorkspaces(actor: MarketingActor): Promise<MarketingWorkspace[]> {
    return this.read((state) =>
      state.workspaces.filter((workspace) => this.canReadWorkspaceIn(state, actor, workspace.id))
    );
  }

  async listAccounts(
    actor: MarketingActor,
    workspaceId: string
  ): Promise<MarketingConnectedAccount[]> {
    return this.read((state) => {
      if (!this.canReadWorkspaceIn(state, actor, workspaceId))
        throw new MarketingAccessError('FORBIDDEN', 'Bạn không có quyền vào workspace này.');
      const owner = activeOwner(state, actor, this.now());
      const agent = activeAgent(state, actor);
      return state.accounts
        .filter(
          (entry) =>
            entry.workspaceId === workspaceId && (owner || agent?.accountId === entry.accountId)
        )
        .map((account) => publicAccount(account, this.now()));
    });
  }

  async canReadWorkspace(actor: MarketingActor, workspaceId: string): Promise<boolean> {
    return this.read((state) => this.canReadWorkspaceIn(state, actor, workspaceId));
  }

  private canReadWorkspaceIn(
    state: MarketingAccountsState,
    actor: MarketingActor,
    workspaceId: string
  ): boolean {
    return (
      activeOwner(state, actor, this.now())?.workspaceId === workspaceId ||
      activeAgent(state, actor)?.workspaceId === workspaceId
    );
  }

  async authorize(
    actor: MarketingActor,
    workspaceId: string,
    accountId: string,
    permission: MarketingPermission
  ): Promise<boolean> {
    return this.read((state) => this.authorizeIn(state, actor, workspaceId, accountId, permission));
  }

  private authorizeIn(
    state: MarketingAccountsState,
    actor: MarketingActor,
    workspaceId: string,
    accountId: string,
    permission: MarketingPermission
  ): boolean {
    if (!findAccount(state, workspaceId, accountId)) return false;
    if (activeOwner(state, actor, this.now())?.workspaceId === workspaceId) return true;
    const agent = activeAgent(state, actor);
    return (
      agent?.workspaceId === workspaceId &&
      agent.accountId === accountId &&
      agent.permissions.includes(permission)
    );
  }

  async canReadWorkspaceByActorId(actorId: string, workspaceId: string): Promise<boolean> {
    return this.read((state) =>
      [...state.owners, ...state.agents].some(
        (entry) => entry.actorId === actorId && entry.workspaceId === workspaceId
      )
    );
  }

  async isOwnerByActorId(actorId: string, workspaceId: string): Promise<boolean> {
    return this.read((state) =>
      state.owners.some((entry) => entry.actorId === actorId && entry.workspaceId === workspaceId)
    );
  }

  // Callers obtain actor IDs from authenticate(); never accept one from request input.
  async authorizeActorId(
    actorId: string,
    workspaceId: string,
    accountId: string,
    permission: MarketingPermission
  ): Promise<boolean> {
    return this.read((state) => {
      if (!findAccount(state, workspaceId, accountId)) return false;
      if (
        state.owners.some((entry) => entry.actorId === actorId && entry.workspaceId === workspaceId)
      )
        return true;
      return state.agents.some(
        (entry) =>
          entry.actorId === actorId &&
          entry.workspaceId === workspaceId &&
          entry.accountId === accountId &&
          entry.permissions.includes(permission)
      );
    });
  }

  async isOwner(actor: MarketingActor, workspaceId: string): Promise<boolean> {
    return this.read((state) => this.isOwnerIn(state, actor, workspaceId));
  }

  private isOwnerIn(
    state: MarketingAccountsState,
    actor: MarketingActor,
    workspaceId: string
  ): boolean {
    return activeOwner(state, actor, this.now())?.workspaceId === workspaceId;
  }

  async listAgents(actor: MarketingActor, workspaceId: string): Promise<MarketingAgent[]> {
    return this.read((state) => {
      this.requireOwner(state, actor, workspaceId);
      return state.agents.filter((entry) => entry.workspaceId === workspaceId).map(publicAgent);
    });
  }

  async createAgent(
    actor: MarketingActor,
    workspaceId: string,
    accountId: string,
    name: string,
    permissions = defaultPermissions
  ) {
    const trimmedName = name.trim();
    if (!trimmedName || trimmedName.length > 100)
      throw new MarketingAccessError('INVALID_INPUT', 'Tên trợ lý cần từ 1 đến 100 ký tự.');
    const credential = uniqueToken('agent');
    return this.store.transact((state) => {
      this.requireOwner(state, actor, workspaceId);
      if (!findAccount(state, workspaceId, accountId))
        throw new MarketingAccessError('NOT_FOUND', 'Không tìm thấy tài khoản Threads.');
      const agent: AgentGrant = {
        actorId: randomUUID(),
        workspaceId,
        accountId,
        name: trimmedName,
        credentialDigest: digest(credential),
        permissions: this.checkedPermissions(permissions),
      };
      state.agents.push(agent);
      return { ...publicAgent(agent), credential };
    });
  }

  async setAgentPermissions(
    actor: MarketingActor,
    workspaceId: string,
    agentId: string,
    permissions: MarketingPermission[]
  ): Promise<MarketingAgent> {
    return this.store.transact((state) => {
      this.requireOwner(state, actor, workspaceId);
      const agent = state.agents.find(
        (entry) => entry.workspaceId === workspaceId && entry.actorId === agentId
      );
      if (!agent) throw new MarketingAccessError('NOT_FOUND', 'Không tìm thấy trợ lý.');
      agent.permissions = this.checkedPermissions(permissions);
      return publicAgent(agent);
    });
  }

  async revokeAgent(actor: MarketingActor, workspaceId: string, agentId: string): Promise<void> {
    await this.store.transact((state) => {
      this.requireOwner(state, actor, workspaceId);
      state.agents = state.agents.filter(
        (entry) => entry.workspaceId !== workspaceId || entry.actorId !== agentId
      );
    });
  }

  async beginConnection(
    actor: MarketingActor,
    workspaceId: string,
    accountId?: string
  ): Promise<string> {
    const oauth = this.requireOAuth();
    const stateToken = uniqueToken('state');
    const url = oauth.authorizationUrl(stateToken);
    await this.store.transact((state) => {
      this.requireBrowserOwner(state, actor, workspaceId);
      if (accountId && !findAccount(state, workspaceId, accountId))
        throw new MarketingAccessError('NOT_FOUND', 'Không tìm thấy tài khoản Threads.');
      const now = this.now();
      state.connections = state.connections.filter(
        (connection) =>
          connection.expiresAt > now &&
          (connection.sessionDigest !== actor.sessionDigest ||
            connection.workspaceId !== workspaceId ||
            connection.accountId !== accountId)
      );
      state.connections.push({
        digest: digest(stateToken),
        sessionDigest: actor.sessionDigest,
        workspaceId,
        accountId,
        expiresAt: now + oauthStateLifetime,
        exchanging: false,
      });
    });
    return url;
  }

  async completeConnection(
    actor: MarketingActor,
    stateToken: string,
    code: string
  ): Promise<MarketingConnectedAccount> {
    const oauth = this.requireOAuth();
    const stateDigest = digest(stateToken);
    await this.store.transact((state) => {
      const connection = this.requireConnection(state, actor, stateDigest);
      if (connection.exchanging)
        throw new MarketingAccessError('INVALID_STATE', 'Kết nối Threads đang được xử lý.');
      connection.exchanging = true;
    });
    try {
      const result = await this.exchangeOAuth(oauth, code);
      return await this.store.transact((state) => {
        const connection = this.requireConnection(state, actor, stateDigest);
        const { workspaceId, accountId } = connection;
        const current = accountId
          ? findAccount(state, workspaceId, accountId)
          : state.accounts.find(
              (account) =>
                account.workspaceId === workspaceId &&
                account.threadsUserId === result.threadsUserId
            );
        if (current && current.threadsUserId !== result.threadsUserId)
          throw new MarketingAccessError(
            'INVALID_INPUT',
            'Hãy đăng nhập đúng tài khoản Threads đã chọn.'
          );
        const account = MarketingAccountSchema.parse({
          workspaceId,
          accountId: current?.accountId ?? randomUUID(),
          threadsUserId: result.threadsUserId,
          username: result.username,
        });
        const connected = {
          ...account,
          accessToken: result.accessToken,
          expiresAt: this.now() + result.expiresIn * 1000,
          needsReconnect: false,
        };
        if (current) Object.assign(current, connected);
        else state.accounts.push(connected);
        state.connections = state.connections.filter((entry) => entry.digest !== stateDigest);
        return publicAccount(connected, this.now());
      });
    } catch (error) {
      await this.store.transact((state) => {
        state.connections = state.connections.filter((entry) => entry.digest !== stateDigest);
      });
      throw error;
    }
  }

  async getPublishingCredentials(actor: MarketingActor, workspaceId: string, accountId: string) {
    return this.getAccountCredentials(actor, workspaceId, accountId, 'post.publish');
  }

  async getReplyCredentials(actor: MarketingActor, workspaceId: string, accountId: string) {
    return this.getAccountCredentials(actor, workspaceId, accountId, 'post.reply');
  }

  async getReportCredentials(actor: MarketingActor, workspaceId: string, accountId: string) {
    return this.getAccountCredentials(actor, workspaceId, accountId, 'report.read');
  }

  private async getAccountCredentials(
    actor: MarketingActor,
    workspaceId: string,
    accountId: string,
    permission: 'post.publish' | 'post.reply' | 'report.read'
  ) {
    return this.read((state) => {
      if (!this.authorizeIn(state, actor, workspaceId, accountId, permission)) {
        throw new MarketingAccessError(
          'FORBIDDEN',
          'Bạn không có quyền thực hiện thao tác này trên tài khoản Threads.'
        );
      }
      const account = findAccount(state, workspaceId, accountId);
      if (!account || account.needsReconnect || account.expiresAt <= this.now())
        throw new MarketingAccessError('INVALID_STATE', 'Hãy kết nối lại tài khoản Threads.');
      return { userId: account.threadsUserId, accessToken: account.accessToken };
    });
  }

  async markPublishingCredentialsInvalid(
    workspaceId: string,
    accountId: string,
    accessToken: string
  ): Promise<void> {
    await this.store.transact((state) => {
      const account = findAccount(state, workspaceId, accountId);
      if (account?.accessToken === accessToken) account.needsReconnect = true;
    });
  }

  private async read<T>(query: (state: MarketingAccountsState) => T): Promise<T> {
    return query(await this.store.read());
  }

  private requireOwner(state: MarketingAccountsState, actor: MarketingActor, workspaceId: string) {
    if (!this.isOwnerIn(state, actor, workspaceId))
      throw new MarketingAccessError(
        'FORBIDDEN',
        'Chỉ chủ workspace có quyền thực hiện thao tác này.'
      );
  }

  private requireBrowserOwner(
    state: MarketingAccountsState,
    actor: MarketingActor,
    workspaceId: string
  ) {
    if (actor.channel !== 'web')
      throw new MarketingAccessError('FORBIDDEN', 'Hãy kết nối Threads từ trình duyệt.');
    this.requireOwner(state, actor, workspaceId);
  }

  private requireOAuth(): MarketingThreadsOAuth {
    if (!this.options.oauth)
      throw new MarketingAccessError('INVALID_STATE', 'Ứng dụng chưa cấu hình kết nối Threads.');
    return this.options.oauth;
  }

  private requireConnection(
    state: MarketingAccountsState,
    actor: MarketingActor,
    stateDigest: string
  ): PendingConnection {
    const pending = state.connections.find(
      (entry) =>
        entry.digest === stateDigest &&
        entry.sessionDigest === actor.sessionDigest &&
        entry.expiresAt > this.now()
    );
    if (!pending)
      throw new MarketingAccessError(
        'INVALID_STATE',
        'Phiên kết nối Threads không hợp lệ hoặc đã hết hạn.'
      );
    this.requireBrowserOwner(state, actor, pending.workspaceId);
    return pending;
  }

  private async exchangeOAuth(oauth: MarketingThreadsOAuth, code: string) {
    try {
      if (!code) throw new Error('Missing OAuth code');
      const result = await oauth.complete(code);
      MarketingAccountSchema.parse({
        workspaceId: 'validation',
        accountId: 'validation',
        ...result,
      });
      if (
        !result.accessToken ||
        !Number.isSafeInteger(result.expiresIn) ||
        result.expiresIn <= 0 ||
        result.expiresIn > 366 * 24 * 60 * 60
      ) {
        throw new Error('Invalid token or expiry');
      }
      return result;
    } catch {
      throw new MarketingAccessError(
        'INVALID_STATE',
        'Meta không kết nối được tài khoản Threads. Hãy thử kết nối lại.'
      );
    }
  }

  private checkedPermissions(permissions: MarketingPermission[]): MarketingPermission[] {
    if (!MarketingAccountPermissionSchema.array().safeParse(permissions).success) {
      throw new MarketingAccessError('INVALID_INPUT', 'Quyền trợ lý không hợp lệ.');
    }
    return [...new Set(permissions)];
  }
}
