import { isAbsolute } from 'node:path';
import { OAuthServer, parseOAuthServerConfig } from './auth/oauth-server.js';
import type { StoredToken } from './auth/oauth.js';
import { readOAuthSettings } from './auth/settings.js';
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
    const oauth = await this.oauth('login');
    if (!oauth) {
      throw new Error(
        'OAuth login requires appId and appSecret in ~/.thrd/settings.json or THREADS_APP_ID and THREADS_APP_SECRET.'
      );
    }
    return oauthStatus(await oauth.authenticate({ reuse: false }));
  }

  async status(): Promise<AuthStatus> {
    const oauth = await this.oauth('session');
    if (oauth) return oauthStatus(await oauth.requireSavedToken());
    const { userId } = this.manualCredentials();
    return { method: 'token', userId };
  }

  async connect(mode: 'mcp' | 'cli'): Promise<ThreadsClient> {
    const oauth = await this.oauth('session');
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

  private async oauth(use: 'login' | 'session'): Promise<OAuthServer | null> {
    const env = this.env;
    const hasEnvOAuth = Boolean(env.THREADS_APP_ID && env.THREADS_APP_SECRET);
    // Keep explicitly configured sessions independent of any home-directory OAuth account.
    if (!hasEnvOAuth && (env.THREADS_ACCESS_TOKEN || env.THREADS_USER_ID)) {
      if (!env.THREADS_ACCESS_TOKEN || !env.THREADS_USER_ID) {
        throw new Error(
          'Manual authentication requires both THREADS_ACCESS_TOKEN and THREADS_USER_ID. Unset both to use ~/.thrd/settings.json.'
        );
      }
      if (use === 'login') {
        throw new Error(
          'Manual authentication does not use OAuth login. Unset THREADS_ACCESS_TOKEN and THREADS_USER_ID to use ~/.thrd/settings.json.'
        );
      }
      return null;
    }

    const settings = hasEnvOAuth ? {} : await readOAuthSettings();
    const appId = env.THREADS_APP_ID ?? settings.appId;
    const appSecret = env.THREADS_APP_SECRET ?? settings.appSecret;
    if (!appId || !appSecret) return null;
    const tokenStorePath = env.THREADS_TOKEN_PATH ?? settings.tokenPath;
    if (tokenStorePath && !isAbsolute(tokenStorePath)) {
      throw new Error('THREADS_TOKEN_PATH must be absolute so MCP and CLI use the same session.');
    }
    return new OAuthServer({
      appId,
      appSecret,
      tokenStorePath,
      ...parseOAuthServerConfig({
        THREADS_OAUTH_HOST: env.THREADS_OAUTH_HOST ?? settings.oauthHost,
        THREADS_OAUTH_PORT: env.THREADS_OAUTH_PORT ?? settings.oauthPort?.toString(),
        THREADS_TLS_CERT: env.THREADS_TLS_CERT ?? settings.tlsCert,
        THREADS_TLS_KEY: env.THREADS_TLS_KEY ?? settings.tlsKey,
        THREADS_REDIRECT_URI: env.THREADS_REDIRECT_URI ?? settings.redirectUri,
      }),
    });
  }

  private manualCredentials() {
    const { THREADS_ACCESS_TOKEN: accessToken, THREADS_USER_ID: userId } = this.env;
    if (!accessToken || !userId) {
      throw new Error(
        'Configure OAuth in ~/.thrd/settings.json or set THREADS_APP_ID and THREADS_APP_SECRET. For manual credentials, set both THREADS_ACCESS_TOKEN and THREADS_USER_ID.'
      );
    }
    return { accessToken, userId };
  }
}
