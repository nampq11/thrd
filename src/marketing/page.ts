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
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)} · thrd</title><style>
:root{color-scheme:light;--ink:#19251f;--muted:#52635a;--line:#d1dbd4;--paper:#fff;--canvas:#eef2ed;--brand:#255240;--accent:#e5eee6}*{box-sizing:border-box}body{margin:0;background:var(--canvas);color:var(--ink);font:16px/1.55 system-ui,sans-serif}a{color:var(--brand);text-underline-offset:.2em}a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:3px solid #008366;outline-offset:3px}header{border-bottom:1px solid var(--line);background:var(--paper)}header>div{max-width:64rem;padding:1rem 1.4rem;margin:auto;display:flex;align-items:center;justify-content:space-between;gap:1rem}header a{font-weight:800;font-size:1.3rem;text-decoration:none}main{max-width:64rem;margin:auto;padding:2rem 1.4rem 4rem}h1,h2,h3{line-height:1.18;letter-spacing:-.02em}h1{font-size:clamp(2rem,5vw,3rem);margin:.45rem 0 1.25rem}h2{margin-top:1.8rem}section,article,.panel{background:var(--paper);border:1px solid var(--line);border-radius:.8rem;margin:1rem 0;padding:1.2rem}article h2,section h2{margin-top:0}form{display:grid;gap:.75rem;max-width:40rem;margin:1rem 0}header form{margin:0}label{font-weight:600;display:grid;gap:.25rem}input,textarea,select,button{font:inherit}input:not([type=checkbox]),textarea,select{width:100%;background:white;color:var(--ink);border:1px solid #839589;border-radius:.35rem;padding:.55rem}textarea{min-height:5rem;resize:vertical}input[type=checkbox]{accent-color:var(--brand)}button{justify-self:start;cursor:pointer;background:var(--brand);color:white;border:1px solid var(--brand);border-radius:.4rem;padding:.5rem .85rem;font-weight:650}button.secondary{background:white;color:var(--brand)}nav{display:flex;flex-wrap:wrap;gap:1rem}.muted,small{color:var(--muted)}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--accent);padding:.9rem;border-radius:.4rem}.post-text{white-space:pre-wrap;overflow-wrap:anywhere}code{overflow-wrap:anywhere}li+li{margin-top:.45rem}.table{overflow:auto}table{border-collapse:collapse;width:100%;min-width:34rem}td,th{text-align:left;padding:.65rem;border-bottom:1px solid var(--line)}fieldset{border:1px solid var(--line);border-radius:.4rem;padding:.85rem}legend{font-weight:700}dd{margin:0 0 .5rem}dt{font-weight:650}
</style></head><body><header><div><a href="/" aria-label="thrd · Không gian làm việc">thrd</a>${csrf ? postForm('/logout', csrf, '<button class="secondary">Đăng xuất</button>') : ''}</div></header><main><h1>${escapeHtml(title)}</h1>${body}</main></body></html>`;
}
