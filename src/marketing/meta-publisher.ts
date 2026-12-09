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

  async getContainerStatus(credentials: PublishingCredentials, containerId: string) {
    const data = await this.request(credentials, graphId.parse(containerId), { fields: 'status' });
    return containerResponse.parse(data).status;
  }

  async publish(credentials: PublishingCredentials, containerId: string): Promise<string> {
    const body = new URLSearchParams({ creation_id: graphId.parse(containerId) });
    const data = await this.request(credentials, `${credentials.userId}/threads_publish`, {}, body);
    return idResponse.parse(data).id;
  }

  async getPublication(
    credentials: PublishingCredentials,
    postId: string
  ): Promise<ThreadsPublication> {
    const data = await this.request(credentials, graphId.parse(postId), {
      fields: 'id,permalink,timestamp',
    });
    const post = publicationResponse.parse(data);
    return {
      threadsPostId: post.id,
      permalink: post.permalink,
      publishedAt: new Date(post.timestamp).toISOString(),
    };
  }

  async reconcile(credentials: PublishingCredentials, containerId: string) {
    const status = await this.getContainerStatus(credentials, containerId);
    if (status === 'ERROR' || status === 'EXPIRED') {
      return { status: 'terminal_unpublished' as const };
    }
    // Meta's container status returns the container ID, not the post ID. PUBLISHED and FINISHED
    // cannot safely identify this post after a lost publish response.
    return { status: 'unknown' as const };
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

    const error = graphErrorResponse.safeParse(data);
    const code = error.success ? error.data.error.code : undefined;
    if (response.status === 401 || code === 190) throw new PublishingError('reconnect');
    if (response.status === 429 || (code !== undefined && [4, 17, 32, 613].includes(code))) {
      throw new PublishingError('quota');
    }
    throw new PublishingError('unavailable');
  }
}
