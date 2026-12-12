import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { MarketingError } from '../types/marketing.js';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

export const byCode: Record<MarketingError['code'], number> = {
  INVALID_INPUT: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  INVALID_STATE: 409,
  IDEMPOTENCY_CONFLICT: 409,
  REVISION_CONFLICT: 409,
};

export function check<T extends { ok: true }>(result: T | { ok: false; error: MarketingError }): T {
  if (!result.ok) throw new HttpError(byCode[result.error.code], result.error.message);
  return result;
}

export function respond(
  res: ServerResponse,
  status: number,
  type: string,
  body: string,
  referrerPolicy: 'no-referrer' | 'same-origin' = 'no-referrer'
): void {
  res.writeHead(status, {
    'Content-Type': `${type}; charset=utf-8`,
    'Cache-Control': 'no-store',
    'Content-Security-Policy':
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    'Referrer-Policy': referrerPolicy,
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

export function redirect(res: ServerResponse, location: string): void {
  res.writeHead(303, {
    Location: location,
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
  });
  res.end();
}

async function body(req: IncomingMessage, contentType: string): Promise<string> {
  if (req.headers['content-type']?.split(';')[0]?.trim() !== contentType) {
    throw new HttpError(415, 'Kiểu dữ liệu gửi lên không được hỗ trợ.');
  }
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > 64 * 1024) {
      req.resume();
      throw new HttpError(413, 'Dữ liệu gửi lên quá lớn.');
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function jsonBody(req: IncomingMessage): Promise<unknown> {
  const raw = await body(req, 'application/json');
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new HttpError(400, 'JSON không hợp lệ.');
  }
}

export async function formBody(
  req: IncomingMessage,
  origin: string,
  session?: string
): Promise<URLSearchParams> {
  if (req.headers.origin !== origin) throw new HttpError(403, 'Nguồn gửi biểu mẫu không hợp lệ.');
  const form = new URLSearchParams(await body(req, 'application/x-www-form-urlencoded'));
  if (session) {
    const proof = Buffer.from(form.get('csrf') ?? '');
    const expected = Buffer.from(csrfToken(session));
    if (proof.length !== expected.length || !timingSafeEqual(proof, expected)) {
      throw new HttpError(403, 'Hãy tải lại trang và thử lại.');
    }
  }
  return form;
}

export function csrfToken(session: string): string {
  return createHmac('sha256', session).update('thrd-marketing-form').digest('base64url');
}

const cookieName = 'thrd_marketing';
export function readSession(header?: string): string | undefined {
  for (const cookie of header?.split(';') ?? []) {
    const [name, value] = cookie.trim().split('=', 2);
    if (name === cookieName && value && /^[a-zA-Z0-9_-]+$/.test(value)) return value;
  }
  return undefined;
}

export function setSession(res: ServerResponse, secure: boolean, token?: string): void {
  res.setHeader(
    'Set-Cookie',
    `${cookieName}=${token ?? ''}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}${token ? '' : '; Max-Age=0'}`
  );
}

export function bearer(req: IncomingMessage): string | undefined {
  return /^Bearer ([^\s]+)$/i.exec(req.headers.authorization ?? '')?.[1];
}
