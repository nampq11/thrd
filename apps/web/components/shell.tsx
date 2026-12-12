import type { ReactNode } from 'react';
import { Form } from './forms';

export function Shell({
  title,
  csrf,
  children,
}: {
  title: string;
  csrf?: string;
  children: ReactNode;
}) {
  return (
    <>
      <a
        className="sr-only focus:not-sr-only focus:fixed focus:z-10 focus:bg-base-100 focus:p-3"
        href="#main"
      >
        Đến nội dung
      </a>
      <header className="border-b border-base-300 bg-base-100">
        <div className="navbar mx-auto max-w-6xl justify-between gap-4 px-4 sm:px-8">
          <a
            href="/"
            className="flex items-center gap-2.5 text-xl font-bold tracking-tight"
            aria-label="thrd · Không gian làm việc"
          >
            <span
              aria-hidden="true"
              className="grid size-8 place-items-center rounded-lg bg-base-content text-base-100"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                className="size-5"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              >
                <path d="M5 4h14M12 4v16M7 10h10" />
              </svg>
            </span>
            thrd
          </a>
          {csrf && (
            <Form path="/logout" csrf={csrf}>
              <button type="submit" className="btn btn-sm">
                Đăng xuất
              </button>
            </Form>
          )}
        </div>
      </header>
      <main
        id="main"
        tabIndex={-1}
        className="mx-auto max-w-6xl px-4 pt-8 pb-16 wrap-anywhere sm:px-8 sm:pt-10"
      >
        <h1 className="text-3xl leading-tight font-bold tracking-tight sm:text-4xl">{title}</h1>
        {children}
      </main>
    </>
  );
}

export function Panel({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="card min-w-0 border border-base-300 bg-base-100">
      <div className="card-body gap-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="card-title">{title}</h2>
          {action}
        </div>
        {children}
      </div>
    </section>
  );
}

export interface NavigationLink {
  href: string;
  text: string;
  current?: 'page' | 'location';
}

export function Navigation({ label, links }: { label: string; links: readonly NavigationLink[] }) {
  return (
    <nav
      aria-label={label}
      className="tabs tabs-box my-5 flex-wrap gap-1 border border-base-300 bg-base-100 shadow-none"
    >
      {links.map(({ href, text, current }) => (
        <a
          key={href}
          href={href}
          aria-current={current}
          className={
            current
              ? 'tab tab-active h-auto min-h-10 font-semibold'
              : 'tab h-auto min-h-10 text-base-content/80'
          }
        >
          {text}
        </a>
      ))}
    </nav>
  );
}

export function accountLinks(base: string, draftsCurrent?: 'page' | 'location'): NavigationLink[] {
  return [
    { href: `${base}/drafts`, text: 'Bản nháp', current: draftsCurrent },
    { href: `${base}/inbox`, text: 'Hộp thư' },
    { href: `${base}/report`, text: 'Báo cáo' },
    { href: `${base}/experiments`, text: 'Thử nghiệm' },
  ];
}
