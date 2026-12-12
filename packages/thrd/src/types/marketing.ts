import { z } from 'zod';

const id = z.string().regex(/^[a-zA-Z0-9_-]+$/);
const revision = z.number().int().positive().safe();
const code = z.string().regex(/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/);
const utcTimestamp = z.string().datetime();
const idempotencyKey = id.max(128);

export const MarketingTimeZoneSchema = z.string().refine((value) => {
  // Intl also accepts raw offsets on newer runtimes. Store named zones for DST rules.
  if (value.startsWith('+') || value.startsWith('-')) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}, 'Expected an IANA time zone');

export const MarketingWorkspaceSchema = z.object({
  id,
  name: z.string().trim().min(1),
  timeZone: MarketingTimeZoneSchema,
});

const accountScope = {
  workspaceId: id,
  accountId: id,
};

export const MarketingAccountSchema = z.object({
  ...accountScope,
  threadsUserId: id,
  username: z.string().min(1),
});

export const MarketingCampaignSchema = z.object({
  workspaceId: id,
  campaignId: id,
  campaignCode: code,
  name: z.string().trim().min(1),
});

export const MarketingAccountPermissionSchema = z.enum([
  'draft.read',
  'draft.create',
  'draft.edit',
  'draft.approve',
  'draft.schedule',
  'post.publish',
  'post.reply',
  'report.read',
]);

export const MarketingGrantSchema = z.discriminatedUnion('scope', [
  z
    .object({
      scope: z.literal('workspace'),
      actorId: id,
      workspaceId: id,
      permissions: z.array(z.literal('workspace.read')).min(1),
    })
    .strict(),
  z
    .object({
      scope: z.literal('account'),
      actorId: id,
      ...accountScope,
      permissions: z.array(MarketingAccountPermissionSchema).min(1),
    })
    .strict(),
]);

const webUrl = z
  .string()
  .url()
  .refine((url) => /^https?:\/\//i.test(url), 'Expected an HTTP(S) URL');

export const MarketingDraftContentSchema = z.object({
  objective: z.string().trim().min(1),
  text: z.string().refine((text) => text.trim().length > 0, 'Expected non-empty text'),
  media: z
    .object({
      type: z.enum(['image', 'video']),
      url: webUrl,
    })
    .optional(),
  linkUrl: webUrl.optional(),
  callToAction: z.string().trim().min(1).optional(),
});

export const MarketingDraftProfileSchema = z.object({ profileId: id, profileVersion: revision });

const draftFields = {
  ...accountScope,
  draftId: id,
  campaignId: id,
  campaignCode: code,
  postCode: code,
  revision,
  contentRevision: revision,
  content: MarketingDraftContentSchema,
  profile: MarketingDraftProfileSchema.optional(),
};

const approval = z.object({
  actorId: id,
  contentRevision: revision,
  approvedAt: utcTimestamp,
});

export const MarketingScheduleSchema = z.object({
  publishAt: utcTimestamp,
  timeZone: MarketingTimeZoneSchema,
});

const publication = z.object({
  threadsPostId: id,
  permalink: z.string().url(),
  publishedAt: utcTimestamp,
});

export const MarketingDraftSchema = z
  .discriminatedUnion('status', [
    z.object({ ...draftFields, status: z.literal('draft'), approval: z.null() }).strict(),
    z.object({ ...draftFields, status: z.literal('approved'), approval }).strict(),
    z
      .object({
        ...draftFields,
        status: z.literal('scheduled'),
        approval,
        schedule: MarketingScheduleSchema,
      })
      .strict(),
    z
      .object({
        ...draftFields,
        status: z.literal('published'),
        approval,
        schedule: MarketingScheduleSchema,
        publication,
      })
      .strict(),
  ])
  .superRefine((draft, context) => {
    if (draft.contentRevision > draft.revision) {
      context.addIssue({
        code: 'custom',
        path: ['contentRevision'],
        message: 'Content revision cannot exceed the resource revision',
      });
    }
    if (draft.approval && draft.approval.contentRevision !== draft.contentRevision) {
      context.addIssue({
        code: 'custom',
        path: ['approval', 'contentRevision'],
        message: 'Approval must reference the current content revision',
      });
    }
  });

const createFields = { ...accountScope, idempotencyKey };
const updateFields = { ...createFields, draftId: id, expectedRevision: revision };

export const MarketingCancelScheduleSchema = z.object({
  ...updateFields,
  operation: z.literal('draft.cancelSchedule'),
});

// Identity comes from the authenticated session, never from mutation input.
export const MarketingMutationSchema = z.discriminatedUnion('operation', [
  z.object({
    ...createFields,
    operation: z.literal('draft.create'),
    campaignId: id,
    content: MarketingDraftContentSchema,
    profile: MarketingDraftProfileSchema.optional(),
  }),
  z.object({
    ...updateFields,
    operation: z.literal('draft.edit'),
    content: MarketingDraftContentSchema,
    profile: MarketingDraftProfileSchema.optional(),
  }),
  z.object({
    ...updateFields,
    operation: z.literal('draft.approve'),
  }),
  z.object({
    ...updateFields,
    operation: z.literal('draft.schedule'),
    schedule: MarketingScheduleSchema,
  }),
  z.object({
    ...updateFields,
    operation: z.literal('post.publish'),
  }),
  MarketingCancelScheduleSchema,
]);

const errorFields = { message: z.string().min(1) };

export const MarketingErrorSchema = z.discriminatedUnion('code', [
  z.object({
    ...errorFields,
    code: z.enum([
      'INVALID_INPUT',
      'UNAUTHENTICATED',
      'FORBIDDEN',
      'NOT_FOUND',
      'INVALID_STATE',
      'IDEMPOTENCY_CONFLICT',
    ]),
  }),
  z.object({
    ...errorFields,
    code: z.literal('REVISION_CONFLICT'),
    expectedRevision: revision,
    currentRevision: revision,
  }),
]);

export const MarketingMutationResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), draft: MarketingDraftSchema }),
  z.object({ ok: z.literal(false), error: MarketingErrorSchema }),
]);

export type MarketingWorkspace = z.infer<typeof MarketingWorkspaceSchema>;
export type MarketingAccount = z.infer<typeof MarketingAccountSchema>;
export type MarketingCampaign = z.infer<typeof MarketingCampaignSchema>;
export type MarketingGrant = z.infer<typeof MarketingGrantSchema>;
export type MarketingDraft = z.infer<typeof MarketingDraftSchema>;
export type MarketingDraftProfile = z.infer<typeof MarketingDraftProfileSchema>;
export type MarketingMutation = z.infer<typeof MarketingMutationSchema>;
export type MarketingMutationResult = z.infer<typeof MarketingMutationResultSchema>;
export type MarketingError = z.infer<typeof MarketingErrorSchema>;
