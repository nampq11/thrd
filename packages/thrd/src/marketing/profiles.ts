import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { MarketingStore, StoreSection } from './store.js';

const profileId = z.string().regex(/^[a-zA-Z0-9_-]+$/);
const profileVersion = z.number().int().positive().safe();
const sourceUrl = z
  .string()
  .trim()
  .max(2048)
  .url()
  .refine((value) => {
    try {
      const url = new URL(value);
      return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password;
    } catch {
      return false;
    }
  }, 'Use an HTTP or HTTPS URL without credentials');

export const ProfileInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().min(1).max(3000),
    sourceUrl: sourceUrl.optional(),
    audience: z.string().trim().min(1).max(1000),
    voice: z.string().trim().min(1).max(1000),
    callToAction: z.string().trim().min(1).max(500),
    faq: z
      .array(
        z
          .object({
            question: z.string().trim().min(1).max(300),
            answer: z.string().trim().min(1).max(2000),
          })
          .strict()
      )
      .max(20),
    avoid: z.array(z.string().trim().min(1).max(1000)).max(20),
    offer: z
      .object({ text: z.string().trim().min(1).max(1000), expiresOn: z.string().date().optional() })
      .strict()
      .optional(),
  })
  .strict();

export const ConfirmProfileSchema = z.union([
  z.object({ confirmed: z.literal(true), content: ProfileInputSchema }).strict(),
  z
    .object({
      confirmed: z.literal(true),
      profileId,
      expectedVersion: profileVersion,
      content: ProfileInputSchema,
    })
    .strict(),
]);

export type MarketingProfileInput = z.infer<typeof ProfileInputSchema>;
export type ConfirmProfileInput = z.infer<typeof ConfirmProfileSchema>;

export interface ProfileReference {
  profileId: string;
  profileVersion: number;
}

export interface MarketingProfile {
  workspaceId: string;
  profileId: string;
  version: number;
  content: MarketingProfileInput;
  confirmedBy: string;
  confirmedAt: string;
  writingNotes?: ProfileWritingNote[];
}

export interface ProfileWritingNote {
  experimentId: string;
  weekStart: string;
  text: string;
  updatedAt: string;
}

export function findProfile(
  profiles: readonly MarketingProfile[],
  workspaceId: string,
  id: string,
  version?: number
): MarketingProfile | undefined {
  let latest: MarketingProfile | undefined;
  for (const profile of profiles) {
    if (profile.workspaceId !== workspaceId || profile.profileId !== id) continue;
    if (version !== undefined) {
      if (profile.version === version) return profile;
    } else if (!latest || latest.version < profile.version) {
      latest = profile;
    }
  }
  return latest;
}

export function isProfileOutdated(
  profiles: readonly MarketingProfile[],
  workspaceId: string,
  reference: ProfileReference
): boolean {
  const current = findProfile(profiles, workspaceId, reference.profileId);
  return current !== undefined && current.version > reference.profileVersion;
}

export function reviewProfile(source?: string): MarketingProfileInput {
  const empty: MarketingProfileInput = {
    name: '',
    description: '',
    audience: '',
    voice: '',
    callToAction: '',
    faq: [],
    avoid: [],
  };
  if (!source) return empty;

  const url = new URL(sourceUrl.parse(source));
  if (['betterwithan.com', 'www.betterwithan.com', 'app.betterwithan.com'].includes(url.hostname)) {
    return {
      ...empty,
      name: 'Betterwithan',
      description: 'An là bạn đồng hành AI lắng nghe, hỏi lại và cùng bạn suy nghĩ.',
      sourceUrl: url.href,
      audience: 'Người muốn có một nơi để viết ra điều đang nghĩ và trò chuyện với An.',
      voice:
        'Tiếng Việt gần gũi, bình tĩnh, không phán xét. Mời người đọc tự chọn nhịp trò chuyện.',
      callToAction: 'Trò chuyện với An',
      faq: [
        {
          question: 'Khóa riêng tư hoạt động thế nào?',
          answer:
            'Khóa riêng tư mặc định tắt. Khi bạn chủ động bật khóa, thiết bị mã hóa nội dung và tiêu đề cuộc trò chuyện khi lưu. Máy chủ vẫn xử lý từng lượt trong bộ nhớ để tạo câu trả lời.',
        },
        {
          question: 'Có cần tài khoản để bắt đầu không?',
          answer:
            'Bạn có thể nhắn ngay. Đăng nhập Google để giữ cuộc trò chuyện trên nhiều thiết bị.',
        },
      ],
      avoid: [
        'Tránh cam kết chẩn đoán, điều trị hoặc thay thế dịch vụ y tế hay ứng cứu.',
        'Chỉ nêu mã hóa dữ liệu lưu trữ khi người dùng đã bật khóa riêng tư.',
      ],
    };
  }
  return { ...empty, name: url.hostname, sourceUrl: url.href };
}

interface ProfileState {
  profiles: MarketingProfile[];
  writingNotes?: Array<ProfileWritingNote & { workspaceId: string; profileId: string }>;
}

function withWritingNotes(state: ProfileState, profile: MarketingProfile): MarketingProfile {
  const writingNotes = state.writingNotes
    ?.filter(
      (note) => note.workspaceId === profile.workspaceId && note.profileId === profile.profileId
    )
    .map(({ experimentId, weekStart, text, updatedAt }) => ({
      experimentId,
      weekStart,
      text,
      updatedAt,
    }));
  return writingNotes?.length ? { ...profile, writingNotes } : profile;
}

export class ProfileError extends Error {
  constructor(
    readonly code: 'NOT_FOUND' | 'REVISION_CONFLICT',
    message: string,
    readonly currentVersion?: number
  ) {
    super(message);
    this.name = 'ProfileError';
  }
}

export class ProfileService {
  private readonly section: StoreSection<ProfileState>;

  constructor(
    store: MarketingStore,
    private readonly now = () => new Date()
  ) {
    this.section = store.section('profiles', () => ({ profiles: [] }));
  }

  async list(workspaceId: string): Promise<MarketingProfile[]> {
    const state = await this.section.read();
    const latest = new Map<string, MarketingProfile>();
    for (const profile of state.profiles) {
      if (profile.workspaceId !== workspaceId) continue;
      const previous = latest.get(profile.profileId);
      if (!previous || previous.version < profile.version) latest.set(profile.profileId, profile);
    }
    return [...latest.values()].map((profile) => withWritingNotes(state, profile));
  }

  async get(
    workspaceId: string,
    id: string,
    version?: number
  ): Promise<MarketingProfile | undefined> {
    const state = await this.section.read();
    const profile = findProfile(state.profiles, workspaceId, id, version);
    return profile && version === undefined ? withWritingNotes(state, profile) : profile;
  }

  async saveWritingNote(
    workspaceId: string,
    id: string,
    note: Omit<ProfileWritingNote, 'updatedAt'>
  ): Promise<boolean> {
    return this.section.transact((state) => {
      if (!findProfile(state.profiles, workspaceId, id)) return false;
      state.writingNotes ??= [];
      const index = state.writingNotes.findIndex(
        (entry) =>
          entry.workspaceId === workspaceId &&
          entry.profileId === id &&
          entry.experimentId === note.experimentId &&
          entry.weekStart === note.weekStart
      );
      const saved = { ...note, workspaceId, profileId: id, updatedAt: this.now().toISOString() };
      if (index < 0) state.writingNotes.push(saved);
      else state.writingNotes[index] = saved;
      return true;
    });
  }

  async isOutdated(workspaceId: string, reference: ProfileReference): Promise<boolean> {
    const { profiles } = await this.section.read();
    return isProfileOutdated(profiles, workspaceId, reference);
  }

  async confirm(workspaceId: string, actorId: string, input: unknown): Promise<MarketingProfile> {
    const request = ConfirmProfileSchema.parse(input);
    return this.section.transact((state) => {
      const { profiles } = state;
      let version = 1;
      let id: string;
      if ('profileId' in request) {
        id = request.profileId;
        const current = findProfile(profiles, workspaceId, id);
        if (!current)
          throw new ProfileError('NOT_FOUND', 'Không tìm thấy hồ sơ trong workspace này.');
        if (request.expectedVersion !== current.version) {
          throw new ProfileError(
            'REVISION_CONFLICT',
            'Hồ sơ đã thay đổi. Hãy mở phiên bản hiện tại để xem lại.',
            current.version
          );
        }
        version = current.version + 1;
      } else {
        id = randomUUID();
      }
      const profile: MarketingProfile = {
        workspaceId,
        profileId: id,
        version,
        content: request.content,
        confirmedBy: actorId,
        confirmedAt: this.now().toISOString(),
      };
      profiles.push(profile);
      return withWritingNotes(state, profile);
    });
  }
}
