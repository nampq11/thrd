import { accountPath, workspacePath, type MarketingView } from '@nampham1106/thrd/marketing';
import { Form, Input } from './forms';
import { Navigation, Panel, Shell } from './shell';

type Home = Extract<MarketingView, { kind: 'home' }>;
type Workspace = Extract<MarketingView, { kind: 'workspace' }>;

export function accountLinks(base: string) {
  return [
    { href: `${base}/drafts`, text: 'Bản nháp' },
    { href: `${base}/inbox`, text: 'Hộp thư' },
    { href: `${base}/report`, text: 'Báo cáo' },
    { href: `${base}/experiments`, text: 'Thử nghiệm' },
  ];
}

export function Login() {
  return (
    <Shell title="Đăng nhập">
      <div className="mt-5 max-w-lg">
        <Panel title="Workspace Threads">
          <Form path="/login">
            <Input name="credential" type="password" label="Khóa chủ sở hữu" />
            <button type="submit" className="btn btn-primary justify-self-start">
              Đăng nhập
            </button>
          </Form>
          <div className="flex flex-wrap gap-4">
            <a className="link link-primary" href="/setup">
              Tạo không gian làm việc
            </a>
            <a className="link link-primary" href="/demo/today">
              Xem bảng Hôm nay mẫu
            </a>
          </div>
        </Panel>
      </div>
    </Shell>
  );
}

export function Setup() {
  return (
    <Shell title="Tạo không gian làm việc">
      <div className="mt-5 max-w-lg">
        <Panel title="Thiết lập workspace">
          <Form path="/setup">
            <Input name="setupToken" type="password" label="Mã thiết lập" />
            <Input name="name" label="Tên không gian làm việc" />
            <Input name="timeZone" label="Múi giờ IANA" value="Asia/Ho_Chi_Minh" />
            <button type="submit" className="btn btn-primary justify-self-start">
              Tạo không gian làm việc
            </button>
          </Form>
        </Panel>
      </div>
    </Shell>
  );
}

export function Workspaces({ csrf, workspaces }: Home) {
  return (
    <Shell title="Không gian làm việc" csrf={csrf}>
      <div className="mt-5 max-w-2xl">
        <Panel title="Workspace của bạn">
          {workspaces.length ? (
            <ul className="menu w-full gap-1 rounded-box bg-base-200 p-1.5">
              {workspaces.map(({ id, name }) => (
                <li key={id}>
                  <a className="min-h-11 font-semibold" href={workspacePath(id)}>
                    {name}
                    <span className="ml-auto" aria-hidden="true">
                      ›
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <p>Chưa có không gian làm việc.</p>
          )}
        </Panel>
      </div>
    </Shell>
  );
}

export function Overview({
  csrf,
  workspace,
  base,
  accounts,
  campaigns,
  owner,
  oauthConfigured,
}: Workspace) {
  return (
    <Shell title={workspace.name} csrf={csrf}>
      <p className="mt-2 text-base-content/70">Múi giờ {workspace.timeZone}</p>
      <Navigation
        label="Không gian làm việc"
        links={[
          { href: base, text: 'Tổng quan', current: 'page' },
          { href: `${base}/today`, text: 'Hôm nay' },
          ...(owner
            ? [
                { href: `${base}/profiles`, text: 'Hồ sơ sản phẩm' },
                { href: `${base}/assistant`, text: 'Kết nối trợ lý' },
                { href: `${base}/attribution`, text: 'Đo lường' },
              ]
            : []),
        ]}
      />
      <div className="grid items-start gap-4 md:grid-cols-[3fr_2fr]">
        <Panel title="Tài khoản Threads">
          {accounts.length ? (
            <ul className="divide-y divide-base-300">
              {accounts.map(({ accountId, username, connectionStatus }) => {
                const connected = connectionStatus === 'connected';
                return (
                  <li key={accountId} className="grid gap-3 py-4 first:pt-1 last:pb-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="font-semibold">@{username}</h3>
                      <span
                        className={
                          connected
                            ? 'badge badge-soft badge-success'
                            : 'badge badge-soft badge-warning'
                        }
                      >
                        {connected ? 'Đã kết nối' : 'Cần kết nối lại'}
                      </span>
                    </div>
                    <nav aria-label={`Tài khoản @${username}`} className="flex flex-wrap gap-2">
                      {accountLinks(accountPath(workspace.id, accountId)).map(({ href, text }) => (
                        <a key={href} href={href} className="btn btn-soft">
                          {text}
                        </a>
                      ))}
                    </nav>
                    {owner && oauthConfigured && (
                      <Form path={`${base}/connect`} csrf={csrf}>
                        <input type="hidden" name="accountId" value={accountId} />
                        <button type="submit" className="btn btn-outline justify-self-start">
                          Kết nối lại
                        </button>
                      </Form>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-base-content/70">Chưa có tài khoản Threads.</p>
          )}
          {owner &&
            (oauthConfigured ? (
              <Form path={`${base}/connect`} csrf={csrf}>
                <button type="submit" className="btn btn-primary justify-self-start">
                  Kết nối Threads
                </button>
              </Form>
            ) : (
              <p className="text-base-content/70">
                Cấu hình ứng dụng Meta trên máy chủ để kết nối Threads.
              </p>
            ))}
        </Panel>
        <Panel title="Chiến dịch">
          {campaigns.length ? (
            <ul className="divide-y divide-base-300">
              {campaigns.map(({ campaignId, name, campaignCode }) => (
                <li className="grid gap-1 py-3 first:pt-0" key={campaignId}>
                  <span className="font-semibold">{name}</span>
                  <code className="text-xs text-base-content/70">{campaignCode}</code>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-base-content/70">Chưa có chiến dịch.</p>
          )}
          {owner && (
            <Form path={base} csrf={csrf}>
              <Input name="name" label="Tên chiến dịch" />
              <button type="submit" className="btn btn-primary justify-self-start">
                Tạo chiến dịch
              </button>
            </Form>
          )}
        </Panel>
      </div>
    </Shell>
  );
}
