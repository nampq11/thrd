import { z } from 'zod';

const graphError = z.object({ error: z.object({ code: z.number().int() }) });

export function describeGraphFailure(action: string, status: number, body: unknown): string {
  // A proxy or intermediary can return a non-Graph body. Only print a code from the expected shape.
  const result = graphError.safeParse(body);
  const code = result.success ? result.data.error.code : undefined;
  const detail = code === undefined ? `HTTP ${status}` : `HTTP ${status}, Meta code ${code}`;
  const hint =
    status === 401 || code === 190
      ? ' Run `threads-mcp auth login` or replace `THREADS_ACCESS_TOKEN` if configured manually.'
      : '';
  return `${action} (${detail}).${hint}`;
}
