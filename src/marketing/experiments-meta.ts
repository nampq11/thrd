import { z } from 'zod';
import type { PublishingCredentials } from './scheduler.js';

const graphId = z.string().regex(/^\d{1,40}$/);
const metrics = ['views', 'likes', 'replies', 'reposts', 'quotes', 'shares'] as const;
type MetricName = (typeof metrics)[number];
export type ThreadMetrics = Partial<Record<MetricName, number>>;

const metric = z.object({
  name: z.enum(metrics),
  period: z.literal('lifetime'),
  values: z.array(z.object({ value: z.number().int().nonnegative().safe() })).length(1),
});
const responseSchema = z.object({ data: z.array(z.unknown()) });

export async function readMetaThreadMetrics(
  credentials: PublishingCredentials,
  postId: string,
  fetcher: typeof fetch = fetch
): Promise<ThreadMetrics> {
  const id = graphId.parse(postId);
  const url = new URL(`https://graph.threads.net/v1.0/${id}/insights`);
  url.searchParams.set('metric', metrics.join(','));
  const response = await fetcher(url, {
    headers: { Authorization: `Bearer ${credentials.accessToken}` },
    redirect: 'error',
    signal: AbortSignal.timeout(4_000),
  });
  if (!response.ok) throw new Error('Threads insights could not be loaded.');
  const { data } = responseSchema.parse(await response.json());
  const result: ThreadMetrics = {};
  for (const entry of data) {
    const parsed = metric.safeParse(entry);
    if (parsed.success) result[parsed.data.name] = parsed.data.values[0].value;
  }
  return result;
}
