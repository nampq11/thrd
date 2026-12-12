import { draftLabels, draftPath, jobLabels, type MarketingView } from '@nampham1106/thrd/marketing';
import { DraftForm, Form, Input } from './forms';
import { accountLinks } from './overview';
import { Navigation, Panel, Shell, type NavigationLink } from './shell';
import { ThreadPreview } from './thread-preview';

type DraftList = Extract<MarketingView, { kind: 'drafts' }>;
type Review = Extract<MarketingView, { kind: 'review' }>;

function DraftNav({ view }: { view: DraftList | Review }) {
  const links = accountLinks(view.accountBase);
  return (
    <Navigation
      label={`Tài khoản @${view.account.username}`}
      links={[
        { href: view.base, text: view.workspace.name },
        { href: `${view.base}/today`, text: 'Hôm nay' },
        ...links.map(
          (link): NavigationLink => ({
            ...link,
            current:
              link.href === `${view.accountBase}/drafts`
                ? view.kind === 'review'
                  ? 'location'
                  : 'page'
                : undefined,
          })
        ),
      ]}
    />
  );
}

function DraftBadge({
  status,
  needsReview,
}: {
  status: keyof typeof draftLabels;
  needsReview: boolean;
}) {
  if (needsReview)
    return (
      <span className="badge badge-soft badge-warning h-auto whitespace-normal">
        {jobLabels.needs_review}
      </span>
    );
  return (
    <span
      className={
        status === 'published' ? 'badge badge-soft badge-success' : 'badge badge-soft badge-primary'
      }
    >
      {draftLabels[status]}
    </span>
  );
}

export function Drafts({ view }: { view: DraftList }) {
  const { account, accountBase, csrf, drafts, campaigns, canCreate, profile } = view;
  const compose = canCreate && campaigns.length > 0;
  return (
    <Shell title={`Bản nháp của @${account.username}`} csrf={csrf}>
      <DraftNav view={view} />
      <div className="grid items-start gap-4 md:grid-cols-[minmax(0,5fr)_minmax(0,4fr)]">
        <Panel
          title="Bài viết"
          action={
            compose && (
              <a href="#soan-ban-nhap" className="btn btn-primary btn-sm">
                Soạn bản nháp
              </a>
            )
          }
        >
          {drafts.length ? (
            <ul className="divide-y divide-base-300">
              {drafts.map(({ draft, needsReview, outdated }) => (
                <li key={draft.draftId}>
                  <a
                    className="flex flex-wrap items-center gap-2 py-3 hover:text-primary"
                    href={draftPath(accountBase, draft.draftId)}
                  >
                    <span className="min-w-0 flex-[1_1_9rem] font-semibold">
                      {draft.content.objective}
                    </span>
                    <DraftBadge status={draft.status} needsReview={needsReview} />
                    <span aria-hidden="true">›</span>
                  </a>
                  {outdated && (
                    <p className="pb-2 text-sm text-base-content/70">Hồ sơ đã có phiên bản mới</p>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p>Chưa có bản nháp.</p>
          )}
        </Panel>
        {canCreate && (
          <div id="soan-ban-nhap" tabIndex={-1}>
            <Panel title="Soạn bản nháp">
              {compose ? (
                <DraftForm
                  path={`${accountBase}/drafts`}
                  csrf={csrf}
                  profile={profile}
                  campaigns={campaigns}
                />
              ) : (
                <p>
                  <a className="link link-primary" href={view.base}>
                    Tạo chiến dịch
                  </a>{' '}
                  để bắt đầu soạn.
                </p>
              )}
            </Panel>
          </div>
        )}
      </div>
    </Shell>
  );
}

function localTime(timestamp: string, timeZone: string): string {
  return new Intl.DateTimeFormat('vi-VN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone,
  }).format(new Date(timestamp));
}

function Publication({ view, path }: { view: Review; path: string }) {
  const { csrf, draft, reviewJob, tracking, outdated, workspace } = view;
  const { status, revision } = draft;
  return (
    <Panel
      title="Xuất bản"
      action={<DraftBadge status={status} needsReview={Boolean(reviewJob)} />}
    >
      {outdated && (
        <p className="alert alert-warning alert-soft">
          Hồ sơ sản phẩm đã có phiên bản mới. Kiểm tra nội dung trước khi đăng.
        </p>
      )}
      {(status === 'scheduled' || status === 'published') && (
        <p>
          Giờ đăng{' '}
          <time dateTime={draft.schedule.publishAt}>
            {localTime(draft.schedule.publishAt, draft.schedule.timeZone)}
          </time>{' '}
          ({draft.schedule.timeZone})
        </p>
      )}
      {status === 'published' && /^https?:\/\//i.test(draft.publication.permalink) && (
        <a className="link link-primary" href={draft.publication.permalink} rel="noreferrer">
          Xem bài trên Threads ({draft.publication.threadsPostId})
        </a>
      )}
      {view.canApprove && (
        <Form path={path} csrf={csrf} revision={revision}>
          <button className="btn btn-primary justify-self-start" name="intent" value="approve">
            Duyệt phiên bản {revision}
          </button>
        </Form>
      )}
      {view.canSchedule && (
        <>
          <Form path={path} csrf={csrf} revision={revision}>
            <Input
              label={`Giờ đăng (${workspace.timeZone})`}
              name="publishAt"
              type="datetime-local"
            />
            <button className="btn btn-primary justify-self-start" name="intent" value="schedule">
              {status === 'scheduled' ? 'Đổi giờ đăng' : 'Hẹn giờ'}
            </button>
          </Form>
          {status === 'scheduled' && (
            <Form path={path} csrf={csrf} revision={revision}>
              <button className="btn btn-outline justify-self-start" name="intent" value="cancel">
                Hủy lịch
              </button>
            </Form>
          )}
        </>
      )}
      {view.canConfirmPublished && reviewJob && (
        <Form path={path} csrf={csrf} revision={revision}>
          <Input
            label="Liên kết hoặc ID bài đã đăng trên Threads"
            name="postId"
            value={reviewJob.threadsPostId}
          />
          <button
            className="btn btn-primary justify-self-start"
            name="intent"
            value="confirm-published"
          >
            Xác nhận đã đăng
          </button>
        </Form>
      )}
      {view.canConfirmUnpublished && (
        <Form path={path} csrf={csrf} revision={revision}>
          <label className="flex items-start gap-2">
            <input
              className="checkbox checkbox-sm"
              type="checkbox"
              name="checkedThreads"
              value="yes"
              required
            />{' '}
            Tôi đã kiểm tra tài khoản Threads và xác nhận bài chưa đăng.
          </label>
          <button
            className="btn btn-outline justify-self-start"
            name="intent"
            value="confirm-unpublished"
          >
            Đóng lịch để hẹn lại
          </button>
        </Form>
      )}
      {tracking && (
        <div className="grid gap-2 border-t border-base-300 pt-3">
          <p className="text-sm">
            Mã theo dõi: <code>{tracking}</code>
          </p>
          {view.canTrack && (
            <Form path={path} csrf={csrf} revision={revision}>
              <button className="btn btn-outline justify-self-start" name="intent" value="track">
                Dùng URL theo dõi
              </button>
            </Form>
          )}
        </div>
      )}
    </Panel>
  );
}

export function DraftReview({ view }: { view: Review }) {
  const { account, accountBase, csrf, draft, jobs, postText, profile } = view;
  const path = draftPath(accountBase, draft.draftId);
  return (
    <Shell title={draft.content.objective} csrf={csrf}>
      <DraftNav view={view} />
      <div className="grid items-start gap-4 md:grid-cols-[minmax(0,5fr)_minmax(0,4fr)]">
        <ThreadPreview
          username={account.username}
          revision={draft.revision}
          text={postText}
          media={draft.content.media}
        />
        <div className="grid min-w-0 gap-4">
          <Publication view={view} path={path} />
          {profile && (
            <Panel title="Sửa bản nháp">
              <DraftForm path={path} csrf={csrf} draft={draft} profile={profile} />
            </Panel>
          )}
          {jobs.length > 0 && (
            <Panel title="Lịch sử xuất bản">
              <ul className="divide-y divide-base-300">
                {jobs.map((job) => (
                  <li className="py-2 first:pt-0" key={job.jobId}>
                    <time dateTime={job.publishAt}>{localTime(job.publishAt, job.timeZone)}</time> ·{' '}
                    {jobLabels[job.status]}
                    {job.status === 'reconnecting' && (
                      <>
                        {' '}
                        ·{' '}
                        <a className="link link-primary" href={view.base}>
                          Kết nối lại tài khoản
                        </a>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
      </div>
    </Shell>
  );
}
