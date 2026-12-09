import { z } from 'zod';
import { inboxId } from './inbox-contract.js';
import type { PublishingCredentials } from './scheduler.js';

export interface InboxRemoteItem {
  id: string;
  text?: string;
  username?: string;
  permalink?: string;
  timestamp: string;
}

interface InboxPage<T> {
  items: T[];
  next?: string;
}

export interface InboxSource {
  posts(credentials: PublishingCredentials, after?: string): Promise<InboxPage<string>>;
  replies(
    credentials: PublishingCredentials,
    postId: string,
    after?: string
  ): Promise<InboxPage<InboxRemoteItem>>;
  mentions(credentials: PublishingCredentials, after?: string): Promise<InboxPage<InboxRemoteItem>>;
}

export class InboxSourceError extends Error {
  constructor(readonly reason: 'reconnect' | 'permission' | 'cursor' | 'unavailable') {
    super(reason);
  }
}

const paging = z
  .object({
    next: z.string().optional(),
    cursors: z.object({ after: z.string().min(1).max(8192).optional() }).optional(),
  })
  .optional();
const postsPage = z.object({ data: z.array(z.object({ id: inboxId })).max(100), paging });
const itemsPage = z.object({
  data: z
    .array(
      z.object({
        id: inboxId,
        text: z.string().max(15_000).nullish(),
        username: z.string().max(100).nullish(),
        permalink: z.string().max(2048).nullish(),
        timestamp: z.string().refine((value) => Number.isFinite(Date.parse(value))),
      })
    )
    .max(100),
  paging,
});
const commonFields = 'id,text,username,permalink,timestamp';

function nextCursor(page: { paging?: z.infer<typeof paging> }, previous?: string) {
  if (!page.paging?.next) return undefined;
  const cursor = page.paging.cursors?.after;
  if (!cursor || cursor === previous) throw new InboxSourceError('cursor');
  return cursor;
}

function safePermalink(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      ['threads.com', 'www.threads.com', 'threads.net', 'www.threads.net'].includes(url.hostname)
    ) {
      return url.href;
    }
  } catch {
    // Meta may omit a link for an unavailable or restricted post.
  }
  return undefined;
}

export class MetaInboxSource implements InboxSource {
  constructor(private readonly fetcher: typeof fetch = fetch) {}

  async posts(credentials: PublishingCredentials, after?: string) {
    const id = inboxId.parse(credentials.userId);
    const page = postsPage.parse(await this.get(credentials, `${id}/threads`, 'id', after));
    return { items: page.data.map((entry) => entry.id), next: nextCursor(page, after) };
  }

  async replies(credentials: PublishingCredentials, postId: string, after?: string) {
    return this.getItems(credentials, `${inboxId.parse(postId)}/replies`, after);
  }

  async mentions(credentials: PublishingCredentials, after?: string) {
    return this.getItems(credentials, `${inboxId.parse(credentials.userId)}/mentions`, after);
  }

  private async getItems(credentials: PublishingCredentials, path: string, after?: string) {
    const page = itemsPage.parse(await this.get(credentials, path, commonFields, after));
    return {
      items: page.data.map(
        (entry): InboxRemoteItem => ({
          id: entry.id,
          text: entry.text ?? undefined,
          username: entry.username ?? undefined,
          permalink: safePermalink(entry.permalink),
          timestamp: new Date(entry.timestamp).toISOString(),
        })
      ),
      next: nextCursor(page, after),
    };
  }

  private async get(
    credentials: PublishingCredentials,
    path: string,
    fields: string,
    after?: string
  ) {
    const url = new URL(path, 'https://graph.threads.net/v1.0/');
    url.search = new URLSearchParams({ fields, limit: '25' }).toString();
    if (after) url.searchParams.set('after', after);
    const response = await this.fetcher(url, {
      headers: { Authorization: `Bearer ${credentials.accessToken}` },
      redirect: 'error',
      signal: AbortSignal.timeout(4_000),
    });
    const data: unknown = await response.json();
    if (response.ok) return data;
    const parsed = z
      .object({ error: z.object({ code: z.number(), message: z.string().optional() }) })
      .safeParse(data);
    const code = parsed.success ? parsed.data.error.code : undefined;
    const message = parsed.success ? (parsed.data.error.message ?? '') : '';
    if (code === 190) throw new InboxSourceError('reconnect');
    if (code === 10 || code === 200) throw new InboxSourceError('permission');
    // Graph documents invalid "after" cursors only as code 100 with a "(#100) ... cursor" message and no
    // error_subcode. If Meta rewords it, an expired cursor degrades to `unavailable` instead of restarting.
    if (
      after &&
      code === 100 &&
      /(?:cursor|paging).*(?:invalid|expired)|(?:invalid|expired).*(?:cursor|paging)/i.test(message)
    ) {
      throw new InboxSourceError('cursor');
    }
    console.error(
      `Threads inbox request ${path} failed:`,
      `HTTP ${response.status}${code === undefined ? '' : `, Meta code ${code}`}`
    );
    throw new InboxSourceError('unavailable');
  }
}
