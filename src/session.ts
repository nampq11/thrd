import { isAbsolute } from 'node:path';
import { OAuthServer, parseOAuthServerConfig } from './auth/oauth-server.js';
import type { StoredToken } from './auth/oauth.js';
import { readOAuthSettings } from './auth/settings.js';
import { ThreadsClient } from './client/threads-client.js';

type OAuthStatus = { method: 'oauth'; userId: string; expiresAt: string };
type AuthStatus = OAuthStatus | { method: 'token'; userId: string };

type ResolvedAuth =
  | { method: 'oauth'; server: OAuthServer }
  | { method: 'token'; accessToken: string; userId: string };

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
    const auth = await this.resolveAuth(
      'OAuth login requires appId and appSecret in ~/.thrd/settings.json or THREADS_APP_ID and THREADS_APP_SECRET.'
    );
    if (auth.method === 'token') {
      throw new Error(
        'Manual authentication does not use OAuth login. Unset THREADS_ACCESS_TOKEN and THREADS_USER_ID to use ~/.thrd/settings.json.'
      );
    }
    return oauthStatus(await auth.server.authenticate({ reuse: false }));
  }

  async status(): Promise<AuthStatus> {
    const auth = await this.resolveAuth();
    if (auth.method === 'oauth') return oauthStatus(await auth.server.requireSavedToken());
    return { method: 'token', userId: auth.userId };
  }

  async connect(mode: 'mcp' | 'cli'): Promise<ThreadsClient> {
    const auth = await this.resolveAuth();
    if (auth.method === 'oauth') {
      const tokenManager = await auth.server.getTokenManager({ interactive: mode === 'mcp' });
      return new ThreadsClient({ accessToken: '', userId: tokenManager.getUserId(), tokenManager });
    }

    const client = new ThreadsClient({ accessToken: auth.accessToken, userId: auth.userId });
    if (mode === 'mcp' && !(await client.validateToken())) {
      throw new Error('Invalid Threads access token or user ID.');
    }
    return client;
  }

  private async resolveAuth(
    missingMessage = 'Configure OAuth in ~/.thrd/settings.json or set THREADS_APP_ID and THREADS_APP_SECRET. For manual credentials, set both THREADS_ACCESS_TOKEN and THREADS_USER_ID.'
  ): Promise<ResolvedAuth> {
    const env = this.env;
    const {
      THREADS_APP_ID: envAppId,
      THREADS_APP_SECRET: envAppSecret,
      THREADS_ACCESS_TOKEN: accessToken,
      THREADS_USER_ID: userId,
    } = env;
    const hasEnvOAuth = Boolean(envAppId && envAppSecret);
    // Keep explicitly configured sessions independent of any home-directory OAuth account.
    if (!hasEnvOAuth) {
      if (accessToken && userId) return { method: 'token', accessToken, userId };
      if (accessToken || userId) {
        throw new Error(
          'Manual authentication requires both THREADS_ACCESS_TOKEN and THREADS_USER_ID. Unset both to use ~/.thrd/settings.json.'
        );
      }
      // Don't pair one app's ID with another app's secret.
      if (envAppId || envAppSecret) {
        throw new Error(
          'Set both THREADS_APP_ID and THREADS_APP_SECRET, or neither to use ~/.thrd/settings.json.'
        );
      }
    }
    const settings = hasEnvOAuth ? {} : await readOAuthSettings();
    const appId = envAppId ?? settings.appId;
    const appSecret = envAppSecret ?? settings.appSecret;
    if (!appId || !appSecret) throw new Error(missingMessage);
    const tokenStorePath = env.THREADS_TOKEN_PATH ?? settings.tokenPath;
    if (tokenStorePath && !isAbsolute(tokenStorePath)) {
      throw new Error('THREADS_TOKEN_PATH must be absolute so MCP and CLI use the same session.');
    }
    const callback = parseOAuthServerConfig({
      THREADS_OAUTH_HOST: env.THREADS_OAUTH_HOST ?? settings.oauthHost,
      THREADS_OAUTH_PORT: env.THREADS_OAUTH_PORT ?? settings.oauthPort?.toString(),
      THREADS_TLS_CERT: env.THREADS_TLS_CERT ?? settings.tlsCert,
      THREADS_TLS_KEY: env.THREADS_TLS_KEY ?? settings.tlsKey,
      THREADS_REDIRECT_URI: env.THREADS_REDIRECT_URI ?? settings.redirectUri,
    });
    return {
      method: 'oauth',
      server: new OAuthServer({ appId, appSecret, tokenStorePath, ...callback }),
    };
  }
}
