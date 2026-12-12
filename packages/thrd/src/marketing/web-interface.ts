import type { MarketingCampaign, MarketingDraft, MarketingWorkspace } from '../types/marketing.js';
import type { MarketingConnectedAccount } from './accounts.js';
import type { MarketingApp } from './app.js';
import {
  draftCollection,
  draftForReview,
  profileChoices,
  type DraftReviewResolution,
  type DraftSummary,
  type DraftTracking,
  type ProfileChoices,
} from './draft-page-data.js';
import { check, csrfToken, HttpError, readSession } from './http.js';
import { accountPath, workspacePath } from './page.js';
import { configureMarketingWeb } from './runtime.js';
import { formatScheduledPostText, type ScheduledJob } from './scheduler.js';
import { createMarketingRequestHandler } from './web.js';

export { draftLabels, jobLabels } from './draft-page-data.js';
export { accountPath, draftPath, workspacePath } from './page.js';

export type MarketingView =
  | { kind: 'login' }
  | { kind: 'setup' }
  | { kind: 'sign-in' }
  | { kind: 'not-found' }
  | { kind: 'home'; csrf: string; workspaces: MarketingWorkspace[] }
  | {
      kind: 'workspace';
      csrf: string;
      workspace: MarketingWorkspace;
      base: string;
      accounts: MarketingConnectedAccount[];
      campaigns: MarketingCampaign[];
      owner: boolean;
      oauthConfigured: boolean;
    }
  | {
      kind: 'drafts';
      csrf: string;
      workspace: MarketingWorkspace;
      base: string;
      account: MarketingConnectedAccount;
      accountBase: string;
      drafts: DraftSummary[];
      compose?: { campaigns: MarketingCampaign[]; profile: ProfileChoices };
    }
  | {
      kind: 'review';
      csrf: string;
      workspace: MarketingWorkspace;
      base: string;
      account: MarketingConnectedAccount;
      accountBase: string;
      draft: MarketingDraft;
      jobs: ScheduledJob[];
      needsReview: boolean;
      reviewResolution?: DraftReviewResolution;
      tracking?: DraftTracking;
      outdated: boolean;
      profile?: ProfileChoices;
      canApprove: boolean;
      canSchedule: boolean;
      postText: string;
    };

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

async function loadView(
  app: MarketingApp,
  cookie: string | undefined,
  path: string
): Promise<MarketingView> {
  const route = viewRoute(path);
  if (!route) return { kind: 'not-found' };
  if (route.kind === 'setup') return route;
  const session = readSession(cookie);
  const actor = await app.accounts.authenticate(session);
  if (!session || actor?.channel !== 'web') {
    return route.kind === 'home' ? { kind: 'login' } : { kind: 'sign-in' };
  }

  const csrf = csrfToken(session);
  const workspaces = await app.accounts.listWorkspaces(actor);
  if (route.kind === 'home') return { kind: 'home', csrf, workspaces };
  const workspace = workspaces.find(({ id }) => id === route.workspaceId);
  if (!workspace) return { kind: 'not-found' };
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
        kind: 'workspace',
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
    if (!account) return { kind: 'not-found' };
    const scope = { workspaceId, accountId };
    const accountBase = accountPath(workspaceId, accountId);
    if (route.kind === 'drafts') {
      const [{ drafts, profiles }, { campaigns }, canCreate] = await Promise.all([
        draftCollection(app, actor, scope),
        app.drafts.listCampaigns(actor.actorId, { workspaceId }).then(check),
        app.accounts.authorize(actor, workspaceId, accountId, 'draft.create'),
      ]);
      return {
        kind: 'drafts',
        csrf,
        workspace,
        base,
        account,
        accountBase,
        drafts,
        compose: canCreate ? { campaigns, profile: profileChoices(profiles) } : undefined,
      };
    }

    const { editProfiles, ...detail } = await draftForReview(app, actor, scope, route.draftId);
    return {
      kind: 'review',
      ...detail,
      csrf,
      workspace,
      base,
      account,
      accountBase,
      profile: editProfiles ? profileChoices(editProfiles, detail.draft) : undefined,
      postText: formatScheduledPostText(detail.draft.content),
    };
  } catch (error) {
    if (error instanceof HttpError && (error.status === 403 || error.status === 404)) {
      return { kind: 'not-found' };
    }
    throw error;
  }
}

export function openMarketingWeb(env: NodeJS.ProcessEnv) {
  const { app, origin, host, port } = configureMarketingWeb(env);
  return {
    origin,
    host,
    port,
    handle: createMarketingRequestHandler(app, origin),
    view: (cookie: string | undefined, path: string): Promise<MarketingView> =>
      loadView(app, cookie, path),
  };
}
