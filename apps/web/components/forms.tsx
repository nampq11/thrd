import { randomUUID } from 'node:crypto';
import type { MarketingView } from '@nampham1106/thrd/marketing';
import type { ReactNode } from 'react';

type Review = Extract<MarketingView, { kind: 'review' }>;
type DraftList = Extract<MarketingView, { kind: 'drafts' }>;

export function Form({
  path,
  csrf,
  revision,
  children,
}: {
  path: string;
  csrf?: string;
  revision?: number;
  children: ReactNode;
}) {
  return (
    <form action={path} method="post" className="grid gap-3">
      {csrf && <input type="hidden" name="csrf" value={csrf} />}
      {revision !== undefined && (
        <>
          <input type="hidden" name="expectedRevision" value={revision} />
          <input type="hidden" name="idempotencyKey" value={randomUUID()} />
        </>
      )}
      {children}
    </form>
  );
}

export function Input({
  label,
  name,
  type = 'text',
  value,
  optional = false,
}: {
  label: string;
  name: string;
  type?: 'text' | 'url' | 'password' | 'datetime-local';
  value?: string;
  optional?: boolean;
}) {
  return (
    <label className="grid gap-1.5 font-medium">
      <span>{label}</span>
      <input
        className="input w-full text-base font-normal"
        name={name}
        type={type}
        defaultValue={value}
        required={!optional}
      />
    </label>
  );
}

function Select({
  label,
  name,
  value,
  children,
}: {
  label: string;
  name: string;
  value?: string;
  children: ReactNode;
}) {
  return (
    <label className="grid gap-1.5 font-medium">
      <span>{label}</span>
      <select className="select w-full text-base font-normal" name={name} defaultValue={value}>
        {children}
      </select>
    </label>
  );
}

type DraftFormProps = {
  path: string;
  csrf: string;
  profile: NonNullable<Review['profile']>;
} & (
  | { draft: Review['draft']; campaigns?: never }
  | { campaigns: NonNullable<DraftList['compose']>['campaigns']; draft?: never }
);

export function DraftForm(props: DraftFormProps) {
  const { path, csrf, profile } = props;
  const content = props.draft?.content;
  return (
    <Form path={path} csrf={csrf} revision={props.draft?.revision}>
      <input type="hidden" name="intent" value={props.draft ? 'edit' : 'create'} />
      {!props.draft && (
        <>
          <input type="hidden" name="idempotencyKey" value={randomUUID()} />
          <Select label="Chiến dịch" name="campaignId">
            {props.campaigns.map(({ campaignId, name }) => (
              <option key={campaignId} value={campaignId}>
                {name}
              </option>
            ))}
          </Select>
        </>
      )}
      <Select label="Hồ sơ sản phẩm" name="profile" value={profile.selected}>
        {profile.options.map(({ label, value }) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </Select>
      <Input label="Mục tiêu" name="objective" value={content?.objective} />
      <label className="grid gap-1.5 font-medium">
        <span>Nội dung</span>
        <textarea
          className="textarea w-full text-base font-normal"
          name="text"
          rows={6}
          defaultValue={content?.text}
          required
        />
      </label>
      <Select label="Tệp đính kèm" name="mediaType" value={content?.media?.type ?? ''}>
        <option value="">Không có</option>
        <option value="image">Ảnh</option>
        <option value="video">Video</option>
      </Select>
      <Input
        label="URL tệp đính kèm"
        type="url"
        name="mediaUrl"
        value={content?.media?.url}
        optional
      />
      <Input label="Liên kết" type="url" name="linkUrl" value={content?.linkUrl} optional />
      <Input
        label="Lời kêu gọi hành động"
        name="callToAction"
        value={content?.callToAction}
        optional
      />
      <button type="submit" className="btn btn-primary justify-self-start">
        {props.draft ? 'Lưu thay đổi' : 'Tạo bản nháp'}
      </button>
    </Form>
  );
}
