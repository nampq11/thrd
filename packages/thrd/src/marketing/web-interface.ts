import type { MarketingApp } from './app.js';
import { draftCollection, draftForReview, profileChoices } from './draft-page-data.js';
import { check, csrfToken, HttpError, readSession } from './http.js';
import { accountPath, workspacePath } from './page.js';
import { configureMarketingWeb } from './runtime.js';
import { formatScheduledPostText } from './scheduler.js';
import { createMarketingRequestHandler } from './web.js';

export { draftLabels, jobLabels } from './draft-page-data.js';
export { accountPath, draftPath, workspacePath } from './page.js';

type ViewRoute =
  | { kind: 'home' }
  | { kind: 'setup' }
  | { kind: 'workspace'; workspaceId: string }
  | { kind: 'drafts'; workspaceId: string; accountId: string }
  | { kind: 'review'; workspaceId: string; accountId: string; draftId: string };

function viewRoute(path: string): ViewRoute | undefined {
  if (path === '/') return { kind: 'home' };
  if (path === '/setup') return { kind: 'setup' };
  const match = /^\/workspaces\/([\w-]+)(?:\/accounts\/([\w-]+)\/drafts(?:\/([\w-]+))?)?$/.exec(
    path
  );
  if (!match) return;
  const [, workspaceId, accountId, draftId] = match;
  if (!accountId) return { kind: 'workspace', workspaceId };
  if (!draftId) return { kind: 'drafts', workspaceId, accountId };
  return { kind: 'review', workspaceId, accountId, draftId };
}

export function isMarketingView(path: string): boolean {
  return Boolean(viewRoute(path));
}

const notFoundView: { kind: 'not-found' } = { kind: 'not-found' };
const loginView: { kind: 'login' } = { kind: 'login' };
const signInView: { kind: 'sign-in' } = { kind: 'sign-in' };

async function loadView(app: MarketingApp, cookie: string | undefined, path: string) {
  const route = viewRoute(path);
  if (!route) return notFoundView;
  if (route.kind === 'setup') return route;
  const session = readSession(cookie);
  const actor = await app.accounts.authenticate(session);
  if (!session || actor?.channel !== 'web') return route.kind === 'home' ? loginView : signInView;

  const csrf = csrfToken(session);
  const workspaces = await app.accounts.listWorkspaces(actor);
  if (route.kind === 'home') return { ...route, csrf, workspaces };
  const workspace = workspaces.find(({ id }) => id === route.workspaceId);
  if (!workspace) return notFoundView;
  const { workspaceId } = route;
  const base = workspacePath(workspaceId);
  const accounts = await app.accounts.listAccounts(actor, workspaceId);

  try {
    if (route.kind === 'workspace') {
      const [{ campaigns }, owner] = await Promise.all([
        app.drafts.listCampaigns(actor.actorId, { workspaceId }).then(check),
        app.accounts.isOwner(actor, workspaceId),
      ]);
      return {
        ...route,
        csrf,
        workspace,
        base,
        accounts,
        campaigns,
        owner,
        oauthConfigured: app.oauthConfigured,
      };
    }
    const { accountId } = route;
    const account = accounts.find((entry) => entry.accountId === accountId);
    if (!account) return notFoundView;
    const scope = { workspaceId, accountId };
    const accountBase = accountPath(workspaceId, accountId);
    if (route.kind === 'drafts') {
      const [drafts, { campaigns }, profiles, canCreate] = await Promise.all([
        draftCollection(app, actor, scope),
        app.drafts.listCampaigns(actor.actorId, { workspaceId }).then(check),
        app.profiles.list(workspaceId),
        app.accounts.authorize(actor, workspaceId, accountId, 'draft.create'),
      ]);
      return {
        ...route,
        csrf,
        workspace,
        base,
        account,
        accountBase,
        drafts,
        campaigns,
        profile: profileChoices(profiles),
        canCreate,
      };
    }

    const detail = await draftForReview(app, actor, scope, route.draftId);
    const profile = detail.canEdit
      ? profileChoices(await app.profiles.list(workspaceId), detail.draft)
      : undefined;
    return {
      ...route,
      ...detail,
      csrf,
      workspace,
      base,
      account,
      accountBase,
      profile,
      postText: formatScheduledPostText(detail.draft.content),
    };
  } catch (error) {
    if (error instanceof HttpError && (error.status === 403 || error.status === 404))
      return notFoundView;
    throw error;
  }
}

export type MarketingView = Awaited<ReturnType<typeof loadView>>;

export function openMarketingWeb(env: NodeJS.ProcessEnv) {
  const { app, origin, host, port } = configureMarketingWeb(env);
  return {
    origin,
    host,
    port,
    handle: createMarketingRequestHandler(app, origin),
    view: (cookie: string | undefined, path: string) => loadView(app, cookie, path),
  };
}
