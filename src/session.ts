import { isAbsolute } from 'node:path';
import { OAuthServer, parseOAuthServerConfig } from './auth/oauth-server.js';
import type { StoredToken } from './auth/oauth.js';
import { ThreadsClient } from './client/threads-client.js';

type OAuthStatus = { method: 'oauth'; userId: string; expiresAt: string };
type AuthStatus = OAuthStatus | { method: 'token'; userId: string };

function oauthStatus(token: StoredToken): OAuthStatus {
  return {
    method: 'oauth',
    userId: token.userId,
    expiresAt: new Date(token.expiresAt).toISOString(),
  };
}

export class ThreadsSession {
  constructor(private readonly env: NodeJS.ProcessEnv) {}

  async login(): Promise<OAuthStatus> {
    const oauth = this.oauth();
    if (!oauth) throw new Error('OAuth login requires THREADS_APP_ID and THREADS_APP_SECRET.');
    return oauthStatus(await oauth.authenticate({ reuse: false }));
  }

  async status(): Promise<AuthStatus> {
    const oauth = this.oauth();
    if (oauth) return oauthStatus(await oauth.requireSavedToken());
    const { userId } = this.manualCredentials();
    return { method: 'token', userId };
  }

  async connect(mode: 'mcp' | 'cli'): Promise<ThreadsClient> {
    const oauth = this.oauth();
    if (oauth) {
      const tokenManager = await oauth.getTokenManager({ interactive: mode === 'mcp' });
      return new ThreadsClient({ accessToken: '', userId: tokenManager.getUserId(), tokenManager });
    }

    const client = new ThreadsClient(this.manualCredentials());
    if (mode === 'mcp' && !(await client.validateToken())) {
      throw new Error('Invalid Threads access token or user ID.');
    }
    return client;
  }

  private oauth(): OAuthServer | null {
    const {
      THREADS_APP_ID: appId,
      THREADS_APP_SECRET: appSecret,
      THREADS_TOKEN_PATH: tokenStorePath,
    } = this.env;
    if (!appId || !appSecret) return null;
    if (tokenStorePath && !isAbsolute(tokenStorePath)) {
      throw new Error('THREADS_TOKEN_PATH must be absolute so MCP and CLI use the same session.');
    }
    return new OAuthServer({
      appId,
      appSecret,
      tokenStorePath,
      ...parseOAuthServerConfig(this.env),
    });
  }

  private manualCredentials() {
    const { THREADS_ACCESS_TOKEN: accessToken, THREADS_USER_ID: userId } = this.env;
    if (!accessToken || !userId) {
      throw new Error(
        'Configure THREADS_APP_ID and THREADS_APP_SECRET, or set both THREADS_ACCESS_TOKEN and THREADS_USER_ID.'
      );
    }
    return { accessToken, userId };
  }
}
