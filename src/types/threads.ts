import { z } from 'zod';

// Threads API Response Types
export const ThreadsUserSchema = z.object({
  id: z.string(),
  username: z.string(),
  name: z.string().optional(),
  threads_profile_picture_url: z.string().optional(),
  threads_biography: z.string().optional(),
});

export const ThreadsMediaSchema = z.object({
  id: z.string(),
  media_product_type: z.string(),
  // Tolerant reader: Threads returns evolving values here (TEXT_POST, IMAGE,
  // VIDEO, CAROUSEL_ALBUM, REPOST_FACADE, AUDIO, …) and adds more over time.
  // A strict enum rejects a valid API response the moment Meta ships a new
  // type, so we accept any string rather than hard-coding the set.
  media_type: z.string(),
  media_url: z.string().optional(),
  permalink: z.string(),
  username: z.string().optional(),
  text: z.string().optional(),
  timestamp: z.string(),
  shortcode: z.string().optional(),
  thumbnail_url: z.string().optional(),
  children: z
    .object({
      data: z.array(
        z.object({
          id: z.string(),
        })
      ),
    })
    .optional(),
  is_quote_post: z.boolean().optional(),
});

// Graph always returns the ID. Explicit field selection can omit all other fields.
export const SelectedThreadsUserSchema = ThreadsUserSchema.partial().required({ id: true });
export const SelectedThreadsMediaSchema = ThreadsMediaSchema.partial().required({ id: true });

export const ThreadsInsightsSchema = z.object({
  name: z.string(),
  period: z.string(),
  values: z.array(
    z.object({
      value: z.number(),
      end_time: z.string().optional(),
    })
  ),
  title: z.string().optional(),
  description: z.string().optional(),
  id: z.string().optional(),
});

export const ThreadsUserInsightsSchema = ThreadsInsightsSchema.extend({
  values: ThreadsInsightsSchema.shape.values.optional(),
  total_value: z.object({ value: z.number() }).optional(),
  link_total_values: z.array(z.object({ value: z.number(), link_url: z.string() })).optional(),
}).refine(
  ({ values, total_value, link_total_values }) =>
    values !== undefined || total_value !== undefined || link_total_values !== undefined,
  { message: 'Expected values, total_value, or link_total_values' }
);

export const ThreadsRepliesSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      text: z.string().optional(),
      username: z.string().optional(),
      permalink: z.string().optional(),
      timestamp: z.string().optional(),
    })
  ),
  paging: z
    .object({
      cursors: z.object({
        before: z.string().optional(),
        after: z.string().optional(),
      }),
    })
    .optional(),
});

export const ThreadsConversationSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      text: z.string().optional(),
      username: z.string().optional(),
      permalink: z.string().optional(),
      timestamp: z.string().optional(),
    })
  ),
  paging: z
    .object({
      cursors: z.object({
        before: z.string().optional(),
        after: z.string().optional(),
      }),
    })
    .optional(),
});

export const CreateThreadResponseSchema = z.object({
  id: z.string(),
});

export type ThreadsUser = z.infer<typeof ThreadsUserSchema>;
export type ThreadsMedia = z.infer<typeof ThreadsMediaSchema>;
export type SelectedThreadsUser = z.infer<typeof SelectedThreadsUserSchema> &
  Record<string, unknown>;
export type SelectedThreadsMedia = z.infer<typeof SelectedThreadsMediaSchema> &
  Record<string, unknown>;
export interface ThreadsPage<T extends SelectedThreadsMedia = SelectedThreadsMedia> {
  data: T[];
  nextCursor: string | null;
}
export type ThreadsInsights = z.infer<typeof ThreadsInsightsSchema>;
export type ThreadsUserInsights = z.infer<typeof ThreadsUserInsightsSchema>;
export type ThreadsReplies = z.infer<typeof ThreadsRepliesSchema>;
export type ThreadsConversation = z.infer<typeof ThreadsConversationSchema>;
export type CreateThreadResponse = z.infer<typeof CreateThreadResponseSchema>;

// Client Configuration
export interface ThreadsConfig {
  accessToken: string;
  userId: string;
  apiVersion?: string;
  /**
   * Optional token manager for automatic token refresh
   * When provided, the client will automatically refresh tokens as needed
   */
  tokenManager?: {
    getToken: () => Promise<string>;
    getUserId: () => string;
  };
}

// Export for external use
export type { ThreadsConfig as ThreadsClientConfig };

// API Parameters
export interface CreateThreadParams {
  text?: string;
  imageUrl?: string;
  videoUrl?: string;
  replyToId?: string;
  replyControl?: 'everyone' | 'accounts_you_follow' | 'mentioned_only';
}

export interface GetMediaParams {
  fields?: string[];
  limit?: number;
  after?: string;
}

export interface GetInsightsParams {
  metric: string[];
  since?: number;
  until?: number;
}

export interface GetRepliesParams {
  fields?: string[];
  reverse?: boolean;
}
