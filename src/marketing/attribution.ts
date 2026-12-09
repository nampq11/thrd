import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  AttributionCodeSchema,
  AttributionVisitIdSchema,
  marketingLandingLink,
} from './attribution-link.js';
import { draftSection } from './draft-store.js';
import type { MarketingStore, StoreSection } from './store.js';

const postEventSchema = z
  .object({
    event: z.enum(['landing_arrival', 'open_app', 'first_message_sent']),
    campaignCode: AttributionCodeSchema,
    postCode: AttributionCodeSchema,
    visitId: AttributionVisitIdSchema,
  })
  .strict();

export const AttributionEventSchema = z.union([
  z.object({ event: z.literal('connection_check') }).strict(),
  postEventSchema,
]);

type AttributionEvent = z.infer<typeof postEventSchema>['event'];
type AttributionStatus = 'connected' | 'disconnected';

interface AttributionOrigins {
  landingOrigin: string;
  appOrigin: string;
}

interface Connection extends AttributionOrigins {
  workspaceId: string;
  tokenHash: string | null;
  verified: boolean;
}

interface Visit {
  workspaceId: string;
  draftId: string;
  fingerprint: string;
  events: Partial<Record<AttributionEvent, true>>;
}

interface AttributionState {
  connections: Connection[];
  visits: Visit[];
}

export interface PostAttributionReport {
  draftId: string;
  campaignCode: string;
  postCode: string;
  arrivals: number | null;
  openAppClicks: number | null;
  firstMessages: number | null;
  firstMessagesPer100Arrivals: number | null;
}

export interface AttributionReport {
  status: AttributionStatus;
  posts: PostAttributionReport[];
}

type AttributionErrorCode = 'UNAUTHENTICATED' | 'INVALID_INPUT' | 'NOT_FOUND' | 'INVALID_STATE';

type EventResult =
  | { ok: true; duplicate?: boolean }
  | { ok: false; error: { code: AttributionErrorCode; message: string } };

function failure(code: AttributionErrorCode, message: string): EventResult {
  return { ok: false, error: { code, message } };
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function authenticatedConnection(
  state: AttributionState,
  tokenHash: string
): Connection | undefined {
  const input = Buffer.from(tokenHash, 'hex');
  return state.connections.find(
    (connection) =>
      connection.tokenHash && timingSafeEqual(Buffer.from(connection.tokenHash, 'hex'), input)
  );
}

export class AttributionConfigError extends Error {}

function parseOrigin(input: string): string {
  const invalidOrigin = () =>
    new AttributionConfigError(
      'Nhập origin HTTPS, không kèm đường dẫn, tham số hoặc thông tin đăng nhập.'
    );
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw invalidOrigin();
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw invalidOrigin();
  }
  return url.origin;
}

function connectionStatus(connection: Connection | undefined): AttributionStatus {
  return connection?.verified && connection.tokenHash ? 'connected' : 'disconnected';
}

/** Workspace-scoped attribution. The caller checks owner and report grants for control-plane methods. */
export class AttributionService {
  private readonly section: StoreSection<AttributionState>;

  constructor(private readonly store: MarketingStore) {
    this.section = store.section('attribution', () => ({ connections: [], visits: [] }));
  }

  async configure(workspaceId: string, input: AttributionOrigins) {
    const landingOrigin = parseOrigin(input.landingOrigin);
    const appOrigin = parseOrigin(input.appOrigin);
    const ingestToken = `tha_${randomBytes(32).toString('base64url')}`;
    const connection = {
      workspaceId,
      landingOrigin,
      appOrigin,
      tokenHash: hash(ingestToken),
      verified: false,
    };

    await this.section.transact((state) => {
      state.connections = state.connections.filter((entry) => entry.workspaceId !== workspaceId);
      state.connections.push(connection);
    });
    return { ingestToken, landingOrigin, appOrigin, status: connectionStatus(connection) };
  }

  async disconnect(workspaceId: string): Promise<void> {
    await this.section.transact((state) => {
      const connection = state.connections.find((entry) => entry.workspaceId === workspaceId);
      if (connection) {
        connection.tokenHash = null;
        connection.verified = false;
      }
    });
  }

  async connection(workspaceId: string) {
    const state = await this.section.read();
    const connection = state.connections.find((entry) => entry.workspaceId === workspaceId);
    return connection
      ? {
          landingOrigin: connection.landingOrigin,
          appOrigin: connection.appOrigin,
          status: connectionStatus(connection),
        }
      : null;
  }

  async trackingUrl(
    workspaceId: string,
    accountId: string,
    draftId: string
  ): Promise<string | null> {
    const [connection, { drafts }] = await Promise.all([
      this.connection(workspaceId),
      draftSection(this.store).read(),
    ]);
    const draft = drafts.find(
      (entry) =>
        entry.workspaceId === workspaceId &&
        entry.accountId === accountId &&
        entry.draftId === draftId
    );
    if (!connection || !draft?.content.linkUrl) return null;
    const url = new URL(draft.content.linkUrl);
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.origin !== connection.landingOrigin ||
      url.username ||
      url.password
    ) {
      return null;
    }
    return marketingLandingLink(url, draft);
  }

  async ingest(token: string | undefined, input: unknown): Promise<EventResult> {
    if (!token || !/^tha_[A-Za-z0-9_-]{43}$/.test(token)) {
      return failure('UNAUTHENTICATED', 'Invalid attribution credential.');
    }
    const tokenHash = hash(token);
    const current = authenticatedConnection(await this.section.read(), tokenHash);
    if (!current) return failure('UNAUTHENTICATED', 'Invalid attribution credential.');

    const result = AttributionEventSchema.safeParse(input);
    if (!result.success) return failure('INVALID_INPUT', 'Invalid attribution event.');
    const event = result.data;
    return this.section.transact(async (state) => {
      const connection = authenticatedConnection(state, tokenHash);
      if (!connection) return failure('UNAUTHENTICATED', 'Invalid attribution credential.');
      if (event.event === 'connection_check') {
        connection.verified = true;
        return { ok: true };
      }

      const { workspaceId } = connection;
      const { drafts } = await draftSection(this.store).read();
      const draft = drafts.find(
        (entry) =>
          entry.workspaceId === workspaceId &&
          entry.campaignCode === event.campaignCode &&
          entry.postCode === event.postCode
      );
      if (!draft) return failure('NOT_FOUND', 'Unknown campaign or post code.');

      const fingerprint = hash(`${workspaceId}:${event.visitId}`);
      let visit = state.visits.find((entry) => entry.fingerprint === fingerprint);
      if (!visit) {
        visit = { workspaceId, draftId: draft.draftId, fingerprint, events: {} };
        state.visits.push(visit);
      }
      if (visit.draftId !== draft.draftId) {
        return failure('INVALID_STATE', 'This visit already belongs to another post.');
      }
      const duplicate = visit.events[event.event] === true;
      visit.events[event.event] = true;
      connection.verified = true;
      return { ok: true, duplicate };
    });
  }

  async report(workspaceId: string, accountId: string): Promise<AttributionReport> {
    const [state, { drafts }] = await Promise.all([
      this.section.read(),
      draftSection(this.store).read(),
    ]);
    const status = connectionStatus(
      state.connections.find((entry) => entry.workspaceId === workspaceId)
    );
    const totals = new Map<
      string,
      { arrivals: number; openAppClicks: number; firstMessages: number }
    >();
    for (const visit of state.visits) {
      if (visit.workspaceId !== workspaceId || !visit.events.landing_arrival) continue;
      const counts = totals.get(visit.draftId) ?? {
        arrivals: 0,
        openAppClicks: 0,
        firstMessages: 0,
      };
      counts.arrivals++;
      if (visit.events.open_app) counts.openAppClicks++;
      if (visit.events.first_message_sent) counts.firstMessages++;
      totals.set(visit.draftId, counts);
    }

    const posts = drafts
      .filter((draft) => draft.workspaceId === workspaceId && draft.accountId === accountId)
      .map(({ draftId, campaignCode, postCode }) => {
        const counts = totals.get(draftId);
        const arrivals = status === 'connected' ? (counts?.arrivals ?? 0) : null;
        const openAppClicks = status === 'connected' ? (counts?.openAppClicks ?? 0) : null;
        const firstMessages = status === 'connected' ? (counts?.firstMessages ?? 0) : null;
        return {
          draftId,
          campaignCode,
          postCode,
          arrivals,
          openAppClicks,
          firstMessages,
          firstMessagesPer100Arrivals:
            arrivals && firstMessages !== null ? (firstMessages * 100) / arrivals : null,
        };
      });
    return { status, posts };
  }
}
