import { pageStyles } from './page-style.js';

export const chevron =
  '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>';

export function escapeHtml(input: string | number): string {
  return String(input).replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return entities[character];
  });
}

export function hidden(name: string, value: string | number): string {
  return `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`;
}

export function field(
  label: string,
  name: string,
  type = 'text',
  value = '',
  required = true
): string {
  return `<label>${escapeHtml(label)}<input name="${escapeHtml(name)}" type="${escapeHtml(type)}" value="${escapeHtml(value)}"${required ? ' required' : ''}></label>`;
}

export function postForm(action: string, csrf: string, content: string): string {
  return `<form method="post" action="${escapeHtml(action)}">${csrf ? hidden('csrf', csrf) : ''}${content}</form>`;
}

export function workspacePath(workspaceId: string): string {
  return `/workspaces/${encodeURIComponent(workspaceId)}`;
}

export function accountPath(workspaceId: string, accountId: string): string {
  return `${workspacePath(workspaceId)}/accounts/${encodeURIComponent(accountId)}`;
}

export function draftPath(account: string, draftId: string): string {
  return `${account}/drafts/${encodeURIComponent(draftId)}`;
}

export function page(title: string, body: string, csrf?: string): string {
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#ffffff"><title>${escapeHtml(title)} · thrd</title><style>${pageStyles}</style></head><body>
    <header class="site-header"><div>
      <a class="brand" href="/" aria-label="thrd · Không gian làm việc"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 4h14M12 4v16M7 10h10"/></svg>thrd</a>
      ${csrf ? postForm('/logout', csrf, '<button class="secondary">Đăng xuất</button>') : ''}
    </div></header>
    <main><h1>${escapeHtml(title)}</h1>${body}</main>
  </body></html>`;
}
