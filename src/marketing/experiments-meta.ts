import { z } from 'zod';
import type { PublishingCredentials } from './scheduler.js';

const graphId = z.string().regex(/^\d{1,40}$/);
const metrics = ['views', 'likes', 'replies', 'reposts', 'quotes', 'shares'] as const;
type MetricName = (typeof metrics)[number];
export type ThreadMetrics = Partial<Record<MetricName, number>>;

const graphError = z.object({ error: z.object({ code: z.number().int() }) });

export class ThreadMetricsError extends Error {
  constructor(
    readonly statusCode: number,
    readonly metaCode?: number
  ) {
    // Graph error bodies can echo request parameters; keep the log to stable codes.
    super(
      `Threads insights could not be loaded (HTTP ${statusCode}${
        metaCode === undefined ? '' : `, Meta code ${metaCode}`
      }).`
    );
  }
}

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
  const data: unknown = await response.json();
  // A proxy can return a non-Graph body; only a code from the expected shape is trusted.
  if (!response.ok) {
    const parsed = graphError.safeParse(data);
    const metaCode = parsed.success ? parsed.data.error.code : undefined;
    throw new ThreadMetricsError(response.status, metaCode);
  }
  // Unrecognized metric entries are skipped; the report only renders the names it knows.
  const { data: items } = responseSchema.parse(data);
  const result: ThreadMetrics = {};
  for (const entry of items) {
    const parsed = metric.safeParse(entry);
    if (parsed.success) result[parsed.data.name] = parsed.data.values[0].value;
  }
  return result;
}
