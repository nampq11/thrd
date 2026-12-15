import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import {
  MarketingAccountSchema,
  MarketingCampaignSchema,
  MarketingMutationSchema,
  MarketingWorkspaceSchema,
} from '../types/marketing.js';
import { ExperimentReportInput } from './experiments.js';
import {
  inboxId,
  inboxOperationDescriptions,
  inboxOperations,
  replyText,
} from './inbox-contract.js';
import { resolveMarketingSettings } from './settings.js';

const id = MarketingWorkspaceSchema.shape.id;
const accountScope = MarketingAccountSchema.pick({ workspaceId: true, accountId: true }).shape;
export const MarketingOperationScopeSchema = z
  .object({
    workspaceId: accountScope.workspaceId
      .optional()
      .describe('Defaults to the workspace bound to the assistant token'),
    accountId: accountScope.accountId
      .optional()
      .describe('Defaults to the Threads account bound to the assistant token'),
  })
  .passthrough();

export const MarketingReplySchema = z.object({
  operation: z.literal('post.reply'),
  ...accountScope,
  idempotencyKey: id.max(128),
  threadId: inboxId,
  text: replyText,
});

export const MarketingOperationSchema = z.discriminatedUnion('operation', [
  ...MarketingMutationSchema.options,
  ...inboxOperations,
  ExperimentReportInput,
  MarketingReplySchema,
  z.object({ operation: z.literal('workspace.status'), ...accountScope }),
  z.object({ operation: z.literal('draft.read'), ...accountScope, draftId: id }),
  z.object({ operation: z.literal('draft.list'), ...accountScope }),
  z.object({
    operation: z.literal('profile.read'),
    workspaceId: id,
    profileId: id,
    version: z.number().int().positive().safe().optional(),
  }),
  z.object({ operation: z.literal('profile.list'), workspaceId: id }),
  z.object({
    operation: z.literal('report.read'),
    ...accountScope,
    campaignId: MarketingCampaignSchema.shape.campaignId.optional(),
  }),
]);

type MarketingOperationName = z.infer<typeof MarketingOperationSchema>['operation'];

const descriptions: Record<Exclude<MarketingOperationName, 'post.publish'>, string> = {
  ...inboxOperationDescriptions,
  'workspace.status':
    'Check the Threads account bound to your token and your workspace permissions',
  'profile.read': 'Read a confirmed brand profile, optionally at a specific version',
  'profile.list': 'List the current confirmed brand profiles in a marketing workspace',
  'draft.create':
    'Create a marketing draft and return its editUrl for review in a browser. Keep the same idempotency key on an identical retry',
  'draft.edit': 'Edit a marketing draft at the expected revision and return its editUrl',
  'draft.read': 'Read a marketing draft, its current revision and its editUrl',
  'draft.list':
    'List marketing drafts for a Threads account in this workspace, each with an editUrl under editUrls',
  'draft.approve':
    'Approve the exact marketing draft revision that was previewed and return its editUrl',
  'draft.schedule':
    'Schedule or reschedule the approved draft by UTC instant and IANA time zone and return its editUrl',
  'draft.cancelSchedule':
    'Cancel an existing schedule at the expected draft revision and return its editUrl',
  'report.read': 'Read aggregate marketing results for a Threads account or campaign',
  'experiment.report': 'List writing experiments or read the weekly metrics for one experiment',
  'post.reply': 'Publish a reply from a connected account with explicit reply permission',
};

export const marketingOperations = MarketingOperationSchema.options.flatMap((requestSchema) => {
  const { operation, ...fields } = requestSchema.shape;
  const name = operation.value;
  if (name === 'post.publish') return [];
  const { workspaceId, accountId } = MarketingOperationScopeSchema.shape;
  const schema = z
    .object({ ...fields, workspaceId, ...('accountId' in fields ? { accountId } : {}) })
    .strict();
  const converted = zodToJsonSchema(schema, { $refStrategy: 'none' });
  if (!('type' in converted) || converted.type !== 'object') {
    throw new Error(`Expected an object input schema for ${name}`);
  }
  const tool: Tool = {
    name: `marketing_${name.replace('.', '_').replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)}`,
    description: descriptions[name],
    inputSchema: { ...converted, type: 'object' },
  };
  return [{ name, schema, tool }];
});

type MarketingOperation = (typeof marketingOperations)[number];

const responseSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true) }).passthrough(),
  z
    .object({
      ok: z.literal(false),
      error: z.object({ code: z.string().min(1), message: z.string().min(1) }).passthrough(),
    })
    .passthrough(),
]);

function endpoint(value: string): URL {
  let base: URL;
  try {
    base = new URL(value);
  } catch {
    throw new Error(
      'Set THRD_MARKETING_URL or marketing.url to the marketing workspace server origin.'
    );
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  if (
    (base.protocol !== 'https:' && !(local && base.protocol === 'http:')) ||
    base.username ||
    base.password ||
    base.pathname !== '/' ||
    base.search ||
    base.hash
  ) {
    throw new Error(
      'THRD_MARKETING_URL or marketing.url must be an HTTPS origin or a local HTTP origin.'
    );
  }
  return new URL('/api/marketing/operations', base);
}

export class MarketingClient {
  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  async execute(operation: MarketingOperation, input: unknown) {
    const request = operation.schema.safeParse(input);
    if (!request.success) {
      return {
        ok: false as const,
        error: {
          code: 'INVALID_INPUT',
          message: request.error.issues
            .map(({ path, message }) => (path.length ? `${path.join('.')}: ${message}` : message))
            .join('. '),
        },
      };
    }
    const { url, token } = await resolveMarketingSettings(this.env);
    const target = endpoint(url);
    if (!/^[!-~]+$/.test(token)) {
      throw new Error(
        'THRD_MARKETING_TOKEN or marketing.token must be a single printable ASCII token.'
      );
    }
    try {
      const response = await fetch(target, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation: operation.name, ...request.data }),
      });
      const data = responseSchema.parse(await response.json());
      if (response.ok || !data.ok) return data;
    } catch {
      // Fetch and parsing errors can contain URLs or server response text.
    }
    throw new Error('Could not get a valid response from the marketing workspace.');
  }
}
