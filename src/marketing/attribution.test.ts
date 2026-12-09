import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fixture from '../../docs/fixtures/betterwithan-attribution-v1.json';
import domainFixture from '../../docs/fixtures/marketing-v1.json';
import { MarketingDraftSchema } from '../types/marketing.js';
import {
  marketingAppLink,
  marketingLandingLink,
  readAttributionHandoff,
  readTrackedPost,
  replaceLandingLinks,
} from './attribution-link.js';
import {
  AttributionConfigError,
  AttributionEventSchema,
  AttributionService,
} from './attribution.js';
import { draftSection } from './draft-store.js';
import { MarketingStore } from './store.js';

it('replaces raw copies of the selected destination without changing other links or punctuation', () => {
  const post = { campaignCode: 'launch', postCode: 'hello' };
  const tracked = marketingLandingLink(new URL('https://betterwithan.com/'), post);
  const text =
    'Mở (https://betterwithan.com), https://betterwithan.com/. https://betterwithan.com/faq';
  expect(replaceLandingLinks(text, tracked, post)).toBe(
    `Mở (${tracked}), ${tracked}. https://betterwithan.com/faq`
  );
  expect(replaceLandingLinks(tracked, tracked, post)).toBe(tracked);
});

const { id: workspaceId } = domainFixture.workspace;
const { accountId } = domainFixture.account;
const baseDraft = MarketingDraftSchema.parse(
  domainFixture.scenarios.publish.steps[0].response.draft
);
const [check, arrival, click, firstMessage] = fixture.events.map((event) =>
  AttributionEventSchema.parse(event)
);
const origins = { landingOrigin: fixture.landingOrigin, appOrigin: fixture.appOrigin };

async function serve(
  handle: (request: IncomingMessage, response: ServerResponse) => Promise<void>
) {
  const server = createServer((request, response) => {
    void handle(request, response).catch((error: Error) => {
      response.writeHead(500).end(error.message);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected an HTTP port');
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('Betterwithan attribution', () => {
  let directory: string;
  let store: MarketingStore;
  let service: AttributionService;

  async function seed(landingOrigin: string) {
    await draftSection(store).transact((state) => {
      state.drafts.push(
        { ...baseDraft, content: { ...baseDraft.content, linkUrl: landingOrigin } },
        {
          ...baseDraft,
          workspaceId: 'other_workspace',
          draftId: 'other_draft',
          postCode: 'other-post',
        },
        {
          ...baseDraft,
          accountId: 'other_account',
          draftId: 'other_account_draft',
          postCode: 'other-account-post',
        }
      );
    });
  }

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'thrd-attribution-'));
    store = new MarketingStore(directory);
    service = new AttributionService(store);
  });
  afterEach(async () => rm(directory, { recursive: true, force: true }));

  it('matches the handoff fixture and ignores ambiguous post codes', () => {
    const visitId = fixture.events[1].visitId;
    if (!visitId) throw new Error('Expected a fixture arrival visit');
    const landingUrl = new URL(fixture.landingUrl);
    const appUrl = new URL(fixture.appOrigin);
    expect(marketingAppLink(appUrl, landingUrl, 'en', visitId)).toBe(fixture.appUrl);
    landingUrl.searchParams.append('utm_content', 'second-post');
    expect(marketingAppLink(appUrl, landingUrl, 'vi', visitId)).toBe(
      `${fixture.appOrigin}/?lang=vi`
    );
  });

  it('distinguishes an unverified connection, measured zero, and a disconnected connector', async () => {
    await seed(fixture.landingOrigin);
    await expect(service.configure(workspaceId, { ...origins, appOrigin: '' })).rejects.toThrow(
      AttributionConfigError
    );
    await expect(
      service.configure(workspaceId, { ...origins, landingOrigin: `${fixture.landingOrigin}/path` })
    ).rejects.toThrow(AttributionConfigError);
    expect(await service.trackingUrl(workspaceId, accountId, baseDraft.draftId)).toBeNull();
    const initial = await service.report(workspaceId, accountId);
    expect(initial.status).toBe('disconnected');
    expect(initial.posts).toEqual([
      expect.objectContaining({ arrivals: null, firstMessages: null }),
    ]);
    const { ingestToken } = await service.configure(workspaceId, origins);
    expect(await service.report(workspaceId, accountId)).toEqual(initial);
    expect(await service.trackingUrl(workspaceId, accountId, baseDraft.draftId)).toBe(
      fixture.landingUrl
    );
    expect(await service.trackingUrl(workspaceId, 'other_account', baseDraft.draftId)).toBeNull();
    expect(await service.ingest(ingestToken, check)).toEqual({ ok: true });
    expect(await service.report(workspaceId, accountId)).toEqual({
      status: 'connected',
      posts: [
        expect.objectContaining({
          arrivals: 0,
          openAppClicks: 0,
          firstMessages: 0,
          firstMessagesPer100Arrivals: null,
        }),
      ],
    });
    await service.disconnect(workspaceId);
    expect(await service.report(workspaceId, accountId)).toEqual(initial);
    expect(await service.ingest(ingestToken, check)).toMatchObject({
      error: { code: 'UNAUTHENTICATED' },
    });
  });

  it('rejects foreign codes and extra data, then deduplicates concurrent and out-of-order delivery', async () => {
    await seed(fixture.landingOrigin);
    const { ingestToken } = await service.configure(workspaceId, origins);
    expect(await service.ingest(undefined, arrival)).toMatchObject({
      error: { code: 'UNAUTHENTICATED' },
    });
    expect(await service.ingest(ingestToken, { ...arrival, postCode: 'other-post' })).toMatchObject(
      {
        error: { code: 'NOT_FOUND' },
      }
    );
    for (const key of ['message', 'history', 'vaultEnvelope', 'userId', 'chatId']) {
      expect(
        await service.ingest(ingestToken, { ...firstMessage, [key]: 'mock sensitive content' })
      ).toMatchObject({
        error: { code: 'INVALID_INPUT' },
      });
    }
    expect(await service.ingest(ingestToken, firstMessage)).toEqual({ ok: true, duplicate: false });
    expect((await service.report(workspaceId, accountId)).posts[0].firstMessages).toBe(0);
    const attempts = await Promise.all(
      Array.from({ length: 4 }, () =>
        new AttributionService(new MarketingStore(directory)).ingest(ingestToken, arrival)
      )
    );
    expect(attempts.filter((result) => result.ok && !result.duplicate)).toHaveLength(1);
    expect(await service.ingest(ingestToken, firstMessage)).toEqual({ ok: true, duplicate: true });
    expect(
      await service.ingest(ingestToken, { ...arrival, postCode: 'other-account-post' })
    ).toMatchObject({
      error: { code: 'INVALID_STATE' },
    });
    expect(await service.ingest(ingestToken, click)).toEqual({ ok: true, duplicate: false });
    expect(await service.report(workspaceId, 'other_account')).toMatchObject({
      posts: [{ draftId: 'other_account_draft', arrivals: 0 }],
    });
    const persisted = await readFile(join(directory, 'attribution.json'), 'utf8');
    expect(persisted).not.toContain(ingestToken);
    expect(persisted).not.toContain(fixture.events[1].visitId);
    expect(persisted).not.toContain('mock sensitive content');
    const rotated = await service.configure(workspaceId, origins);
    expect(await service.ingest(ingestToken, firstMessage)).toMatchObject({
      error: { code: 'UNAUTHENTICATED' },
    });
    await service.ingest(rotated.ingestToken, check);
    expect(await service.report(workspaceId, accountId)).toMatchObject({
      posts: [
        { arrivals: 1, openAppClicks: 1, firstMessages: 1, firstMessagesPer100Arrivals: 100 },
      ],
    });
  });

  it('preserves codes and language over separate HTTP origins and counts only accepted first turns', async () => {
    const visitId = fixture.events[1].visitId;
    if (!visitId) throw new Error('Expected a fixture arrival visit');
    let ingestToken = '';
    const servers: Awaited<ReturnType<typeof serve>>[] = [];
    try {
      const collector = await serve(async (request, response) => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk);
        const result = await service.ingest(
          request.headers.authorization?.replace(/^Bearer /, ''),
          JSON.parse(Buffer.concat(chunks).toString())
        );
        response.writeHead(result.ok ? 200 : 400).end(JSON.stringify(result));
      });
      servers.push(collector);
      const emit = async (event: unknown) => {
        const response = await fetch(`${collector.origin}${fixture.collectorPath}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${ingestToken}`, 'content-type': 'application/json' },
          body: JSON.stringify(event),
        });
        if (!response.ok) throw new Error(await response.text());
      };
      const app = await serve(async (request, response) => {
        const url = new URL(request.url ?? '/', fixture.appOrigin);
        const handoff = readAttributionHandoff(url);
        if (!handoff || url.pathname === '/failed') {
          response.writeHead(503).end();
          return;
        }
        const { language, ...metadata } = handoff;
        if (request.method === 'POST') await emit({ event: 'first_message_sent', ...metadata });
        response.end(JSON.stringify({ language, ...metadata }));
      });
      servers.push(app);
      const landing = await serve(async (request, response) => {
        const url = new URL(request.url ?? '/', fixture.landingOrigin);
        const post = readTrackedPost(url);
        if (!post) {
          response.writeHead(400).end();
          return;
        }
        const language = url.searchParams.get('lang') === 'en' ? 'en' : 'vi';
        const event = url.pathname === '/open' ? 'open_app' : 'landing_arrival';
        await emit({ event, ...post, visitId });
        const appLink = marketingAppLink(new URL(app.origin), url, language, visitId);
        if (event === 'open_app') response.writeHead(302, { location: appLink }).end();
        else response.end(appLink);
      });
      servers.push(landing);
      await seed(landing.origin);
      ({ ingestToken } = await service.configure(workspaceId, {
        landingOrigin: landing.origin,
        appOrigin: app.origin,
      }));
      const link = await service.trackingUrl(workspaceId, accountId, baseDraft.draftId);
      if (!link) throw new Error('Expected a landing link');
      const landingUrl = new URL(link);
      expect(new URL(await (await fetch(landingUrl)).text()).searchParams.get('lang')).toBe('vi');
      landingUrl.pathname = '/open';
      landingUrl.searchParams.set('lang', 'en');
      const opened = await fetch(landingUrl);
      expect(new URL(opened.url).origin).toBe(app.origin);
      expect(app.origin).not.toBe(landing.origin);
      expect(await opened.json()).toEqual({
        language: 'en',
        campaignCode: baseDraft.campaignCode,
        postCode: baseDraft.postCode,
        visitId,
      });
      const failure = new URL(opened.url);
      failure.pathname = '/failed';
      expect((await fetch(failure, { method: 'POST' })).status).toBe(503);
      expect((await service.report(workspaceId, accountId)).posts[0]).toMatchObject({
        arrivals: 1,
        openAppClicks: 1,
        firstMessages: 0,
        firstMessagesPer100Arrivals: 0,
      });
      expect((await fetch(opened.url, { method: 'POST' })).status).toBe(200);
      expect((await fetch(opened.url, { method: 'POST' })).status).toBe(200);
      await emit({ ...arrival, visitId: randomUUID() });
      expect((await service.report(workspaceId, accountId)).posts[0]).toMatchObject({
        arrivals: 2,
        openAppClicks: 1,
        firstMessages: 1,
        firstMessagesPer100Arrivals: 50,
      });
    } finally {
      await Promise.all(servers.map((server) => server.close()));
    }
  });
});
