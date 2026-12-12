import { z } from 'zod';
import { MarketingAccountSchema } from '../types/marketing.js';

const scope = MarketingAccountSchema.pick({ workspaceId: true, accountId: true }).shape;
export const inboxId = z.string().regex(/^\d{1,40}$/);
export const inboxCategory = z.enum(['question', 'feedback', 'other']);
export const inboxStatus = z.enum(['new', 'assigned', 'resolved']);
export const replyText = z
  .string()
  .trim()
  .min(1)
  .max(1000)
  .refine((value) => [...value].length <= 500, 'Replies may contain up to 500 characters');

const item = { ...scope, itemId: inboxId };
const revision = z.number().int().positive().safe();

const list = z.object({ operation: z.literal('inbox.list'), ...scope });
const sync = z.object({ operation: z.literal('inbox.sync'), ...scope });
const update = z.object({
  operation: z.literal('inbox.update'),
  ...item,
  expectedRevision: revision,
  category: inboxCategory,
  status: inboxStatus,
  assigneeId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,128}$/)
    .nullable(),
  flagSensitive: z.literal(true).optional(),
  reviewSensitive: z.literal(true).optional(),
});
const idea = z.object({ operation: z.literal('inbox.idea'), ...item });
const reply = z.object({
  operation: z.literal('inbox.reply'),
  ...item,
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  text: replyText,
});

export const inboxOperations = [list, sync, update, idea, reply] as const;
export type InboxOperation = z.infer<(typeof inboxOperations)[number]>;

export const inboxOperationDescriptions: Record<InboxOperation['operation'], string> = {
  'inbox.list': 'List replies and mentions for the authorized Threads account',
  'inbox.sync': 'Import the next batch of Threads replies and mentions',
  'inbox.update': 'Categorize, assign or resolve an inbox item at its current revision',
  'inbox.idea': 'Save a recurring inbox question as a content idea',
  'inbox.reply': 'Reply to an inbox item from its connected Threads account',
};
