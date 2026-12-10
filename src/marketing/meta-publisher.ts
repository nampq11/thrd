import { z } from 'zod';
import type { MarketingDraft } from '../types/marketing.js';
import {
  formatScheduledPostText,
  PublishingError,
  type PublishingCredentials,
  type ThreadsPublication,
  type ThreadsPublisher,
} from './scheduler.js';

const graphId = z.string().regex(/^[0-9]+$/);
const idResponse = z.object({ id: graphId });
const quotaResponse = z.object({
  data: z
    .array(
      z.object({
        quota_usage: z.number().nonnegative(),
        config: z.object({ quota_total: z.number().positive() }),
      })
    )
    .nonempty(),
});
const containerResponse = z.object({
  status: z.enum(['IN_PROGRESS', 'FINISHED', 'ERROR', 'EXPIRED', 'PUBLISHED']),
});
const publicationResponse = idResponse.extend({
  permalink: z
    .string()
    .url()
    .refine((value) => new URL(value).protocol === 'https:'),
  timestamp: z.string().refine((value) => Number.isFinite(Date.parse(value))),
});
const graphErrorResponse = z.object({ error: z.object({ code: z.number() }) });

const publishEndpoint = 'threads_publish';
const publicationFields = 'id,permalink,timestamp';
const threadLinkPattern =
  /^https:\/\/(?:www\.)?threads\.(?:com|net)\/@([a-z0-9_.]+)\/post\/([a-z0-9_-]+)\/?(?:[?#].*)?$/i;
const recentPosts = z.object({
  data: z.array(publicationResponse),
  paging: z
    .object({
      next: z.string().optional(),
      cursors: z.object({ after: z.string().min(1).optional() }).optional(),
    })
    .optional(),
});

function toPublication(post: z.infer<typeof publicationResponse>): ThreadsPublication {
  return {
    threadsPostId: post.id,
    permalink: post.permalink,
    publishedAt: new Date(post.timestamp).toISOString(),
  };
}

export class MetaThreadsPublisher implements ThreadsPublisher {
  constructor(private readonly fetcher: typeof fetch = fetch) {}

  async hasQuota(credentials: PublishingCredentials): Promise<boolean> {
    const data = await this.request(credentials, `${credentials.userId}/threads_publishing_limit`, {
      fields: 'quota_usage,config',
    });
    const { quota_usage, config } = quotaResponse.parse(data).data[0];
    return quota_usage < config.quota_total;
  }

  async createContainer(
    credentials: PublishingCredentials,
    content: MarketingDraft['content']
  ): Promise<string> {
    const text = formatScheduledPostText(content);
    if ([...text].length > 500) throw new PublishingError('invalid_content');
    const body = new URLSearchParams({
      media_type: content.media?.type.toUpperCase() ?? 'TEXT',
      text,
    });
    if (content.media) {
      const { type, url } = content.media;
      const protocol = new URL(url).protocol;
      if (protocol !== 'https:' && protocol !== 'http:')
        throw new PublishingError('invalid_content');
      body.set(`${type}_url`, url);
    } else {
      // Meta offers a one-step option for text posts. Always create an unpublished container.
      body.set('auto_publish_text', 'false');
    }
    const data = await this.request(credentials, `${credentials.userId}/threads`, {}, body);
    return idResponse.parse(data).id;
  }

  async createReplyContainer(credentials: PublishingCredentials, threadId: string, text: string) {
    const body = new URLSearchParams({
      media_type: 'TEXT',
      reply_to_id: graphId.parse(threadId),
      text,
      auto_publish_text: 'false',
    });
    const data = await this.request(credentials, `${credentials.userId}/threads`, {}, body);
    return idResponse.parse(data).id;
  }

  async getContainerStatus(credentials: PublishingCredentials, containerId: string) {
    const data = await this.request(credentials, graphId.parse(containerId), { fields: 'status' });
    return containerResponse.parse(data).status;
  }

  async publish(credentials: PublishingCredentials, containerId: string): Promise<string> {
    const body = new URLSearchParams({ creation_id: graphId.parse(containerId) });
    const data = await this.request(
      credentials,
      `${credentials.userId}/${publishEndpoint}`,
      {},
      body
    );
    return idResponse.parse(data).id;
  }

  async getPublication(
    credentials: PublishingCredentials,
    postId: string
  ): Promise<ThreadsPublication> {
    const data = await this.request(credentials, graphId.parse(postId), {
      fields: publicationFields,
    });
    return toPublication(publicationResponse.parse(data));
  }

  async getOwnedPublication(
    credentials: PublishingCredentials,
    reference: string,
    username: string
  ) {
    if (graphId.safeParse(reference).success) {
      const data = await this.request(credentials, reference, {
        fields: `${publicationFields},username`,
      });
      const post = publicationResponse.extend({ username: z.string().min(1) }).parse(data);
      return post.id === reference && post.username.toLowerCase() === username.toLowerCase()
        ? toPublication(post)
        : null;
    }
    const link = threadLinkPattern.exec(reference);
    if (link?.[1].toLowerCase() !== username.toLowerCase()) return null;
    const shortcode = link[2];
    let after: string | undefined;
    for (let page = 0; page < 5; page++) {
      const data = await this.request(credentials, `${credentials.userId}/threads`, {
        fields: publicationFields,
        limit: '100',
        ...(after && { after }),
      });
      const { data: posts, paging } = recentPosts.parse(data);
      const post = posts.find((item) => threadLinkPattern.exec(item.permalink)?.[2] === shortcode);
      if (post) return toPublication(post);
      const cursor = paging?.cursors?.after;
      if (!paging?.next || !cursor || cursor === after) break;
      after = cursor;
    }
    return null;
  }

  async reconcile(credentials: PublishingCredentials, containerId: string) {
    const status = await this.getContainerStatus(credentials, containerId);
    if (status === 'ERROR' || status === 'EXPIRED') {
      return { status: 'terminal_unpublished' as const };
    }
    // The container status can prove publication without returning the post ID.
    return {
      status: status === 'PUBLISHED' ? ('published_unidentified' as const) : ('unknown' as const),
    };
  }

  private async request(
    credentials: PublishingCredentials,
    path: string,
    params: Record<string, string>,
    body?: URLSearchParams
  ): Promise<unknown> {
    graphId.parse(credentials.userId);
    const url = new URL(`https://graph.threads.net/v1.0/${path}`);
    url.search = new URLSearchParams(params).toString();
    const response = await this.fetcher(url, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${credentials.accessToken}` },
      ...(body && { body }),
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    const data: unknown = await response.json().catch(() => null);
    if (response.ok) return data;

    const clientRejection = response.status >= 400 && response.status < 500;
    const error = graphErrorResponse.safeParse(data);
    const code = clientRejection && error.success ? error.data.error.code : undefined;
    // A gateway response alone cannot show whether Graph received a publish request.
    const classifyByStatus = !path.endsWith(`/${publishEndpoint}`);
    if (code === 190 || (classifyByStatus && response.status === 401))
      throw new PublishingError('reconnect');
    if (
      (code !== undefined && [4, 17, 32, 613].includes(code)) ||
      (classifyByStatus && response.status === 429)
    ) {
      throw new PublishingError('quota');
    }
    throw new PublishingError('unavailable');
  }
}
