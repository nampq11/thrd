import { z } from 'zod';
import type { ThreadsClient } from './client/threads-client.js';

export type InputProperty =
  | { type: 'string'; description: string; enum?: readonly string[] }
  | { type: 'number'; description: string; minimum?: number; maximum?: number }
  | { type: 'boolean'; description: string }
  | { type: 'array'; items: { type: 'string' }; description: string };

export type PreparedOperation =
  | { ok: true; execute: (client: ThreadsClient) => Promise<unknown> }
  | { ok: false; error: z.ZodError };

export type Operation = {
  command: readonly [string, ...string[]];
  positional?: string;
  tool: {
    name: string;
    description: string;
    inputSchema: { type: 'object'; properties: Record<string, InputProperty>; required?: string[] };
  };
  prepare(input: unknown): PreparedOperation;
};

function operation<Shape extends z.ZodRawShape>(
  cli: { command: readonly [string, ...string[]]; positional?: keyof Shape & string },
  name: string,
  description: string,
  schema: z.ZodObject<Shape>,
  properties: { [Key in keyof Shape]: InputProperty },
  execute: (client: ThreadsClient, input: z.output<z.ZodObject<Shape>>) => Promise<unknown>
): Operation {
  const required = Object.entries(schema.shape)
    .filter(([, field]) => !field.isOptional())
    .map(([key]) => key);
  return {
    ...cli,
    tool: {
      name,
      description,
      inputSchema: { type: 'object', properties, ...(required.length > 0 && { required }) },
    },
    prepare(input) {
      const result = schema.safeParse(input);
      if (!result.success) return { ok: false, error: result.error };
      return { ok: true, execute: (client) => execute(client, result.data) };
    },
  };
}

const string = (description: string) => ({ type: 'string' as const, description });
const strings = (description: string) => ({
  type: 'array' as const,
  items: { type: 'string' as const },
  description,
});
const number = (description: string) => ({ type: 'number' as const, description });
const boolean = (description: string) => ({ type: 'boolean' as const, description });

const threadId = z.string().min(1);
const fields = z.array(z.string()).optional();
const replyControls = ['everyone', 'accounts_you_follow', 'mentioned_only'] as const;
const replyControl = z.enum(replyControls).optional();
const expectedUserId = z.string().min(1).optional();
const expectedUserIdProperty = string('Only publish if signed in as this Threads user ID');
const getRepliesSchema = z.object({ threadId, fields, reverse: z.boolean().optional() });

export const operations: readonly Operation[] = [
  operation(
    { command: ['profile'] },
    'threads_get_profile',
    "Get the authenticated user's Threads profile including username, name, bio, and profile picture",
    z.object({ fields }),
    {
      fields: strings(
        'Optional fields to retrieve. Defaults to id, username, name, threads_profile_picture_url, threads_biography'
      ),
    },
    (client, params) => client.getProfile(params.fields)
  ),
  operation(
    { command: ['posts', 'list'] },
    'threads_get_threads',
    "Get the authenticated user's posts. Enable includePagination for a result with the next cursor.",
    z.object({
      limit: z.number().min(1).max(100).optional(),
      fields,
      after: z.string().min(1).optional(),
      includePagination: z.boolean().optional(),
    }),
    {
      limit: {
        ...number('Number of threads to retrieve (1-100, default: 25)'),
        minimum: 1,
        maximum: 100,
      },
      fields: strings('Optional fields to retrieve for each thread'),
      after: string('The previous page’s nextCursor, with the same fields and limit'),
      includePagination: boolean('Return { data, nextCursor } instead of the posts array'),
    },
    (client, { includePagination, ...params }) =>
      includePagination ? client.getThreadsPage(params) : client.getThreads(params)
  ),
  operation(
    { command: ['posts', 'get'], positional: 'threadId' },
    'threads_get_thread',
    'Get a specific thread by its ID',
    z.object({ threadId, fields }),
    {
      threadId: string('The ID of the thread to retrieve'),
      fields: strings('Optional fields to retrieve'),
    },
    (client, params) => client.getThread(params.threadId, params.fields)
  ),
  operation(
    { command: ['posts', 'create'] },
    'threads_create_thread',
    'Create a new thread (post) with text, image, or video. Can also be used to reply to another thread.',
    z.object({
      text: z.string().optional(),
      imageUrl: z.string().url().optional(),
      videoUrl: z.string().url().optional(),
      replyToId: z
        .string()
        .refine((id) => id.trim().length > 0, 'Reply target cannot be blank')
        .optional(),
      replyControl,
      expectedUserId,
    }),
    {
      text: string('The text content of the thread'),
      imageUrl: string('URL of an image to include (must be publicly accessible)'),
      videoUrl: string('URL of a video to include (must be publicly accessible)'),
      replyToId: string('The ID of the thread to reply to'),
      replyControl: { ...string('Who can reply to this thread'), enum: replyControls },
      expectedUserId: expectedUserIdProperty,
    },
    (client, { expectedUserId, ...params }) => {
      if (expectedUserId !== undefined) client.assertUserId(expectedUserId);
      return client.createThread(params);
    }
  ),
  operation(
    { command: ['insights'], positional: 'threadId' },
    'threads_get_insights',
    'Get insights (analytics) for a specific thread or for the user account',
    z.object({
      threadId: z.string().optional(),
      metrics: z.array(z.string()).min(1),
      since: z.number().optional(),
      until: z.number().optional(),
    }),
    {
      threadId: string('The ID of the thread (omit for user-level insights)'),
      metrics: strings('Metrics to retrieve (e.g., views, likes, replies, reposts, quotes)'),
      since: number('Unix timestamp for start of time range'),
      until: number('Unix timestamp for end of time range'),
    },
    (client, { threadId, metrics, since, until }) => {
      const params = { metric: metrics, since, until };
      return threadId ? client.getThreadInsights(threadId, params) : client.getUserInsights(params);
    }
  ),
  operation(
    { command: ['posts', 'replies'], positional: 'threadId' },
    'threads_get_replies',
    'Get replies to a specific thread',
    getRepliesSchema,
    {
      threadId: string('The ID of the thread'),
      fields: strings('Optional fields to retrieve for each reply'),
      reverse: boolean('Whether to reverse the order of replies'),
    },
    (client, { threadId, fields, reverse }) => client.getReplies(threadId, { fields, reverse })
  ),
  operation(
    { command: ['posts', 'conversation'], positional: 'threadId' },
    'threads_get_conversation',
    'Get the full conversation thread including the original post and all replies',
    getRepliesSchema,
    {
      threadId: string('The ID of the thread'),
      fields: strings('Optional fields to retrieve'),
      reverse: boolean('Whether to reverse the order of replies'),
    },
    (client, { threadId, fields, reverse }) => client.getConversation(threadId, { fields, reverse })
  ),
  operation(
    { command: ['posts', 'reply'], positional: 'threadId' },
    'threads_reply_to_thread',
    'Reply to an existing thread',
    z.object({ threadId, text: z.string().min(1), replyControl, expectedUserId }),
    {
      threadId: string('The ID of the thread to reply to'),
      text: string('The text content of the reply'),
      replyControl: { ...string('Who can reply to this reply'), enum: replyControls },
      expectedUserId: expectedUserIdProperty,
    },
    (client, { expectedUserId, threadId, text, replyControl }) => {
      if (expectedUserId !== undefined) client.assertUserId(expectedUserId);
      return client.replyToThread(threadId, text, replyControl);
    }
  ),
];
