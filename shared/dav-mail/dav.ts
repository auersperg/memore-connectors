// Shared WebDAV HTTP client for CalDAV & CardDAV MMP/1 modules.
// Uses manual redirects so cross-origin iCloud shard redirects (*.icloud.com)
// cleanly re-attach ctx.basic('username', 'password') through the egress gate.

import { ModuleError } from '@memore/module';
import { strictUtf8Decoder } from './encoding.js';

const MAX_REDIRECTS = 5;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

export interface DavAuthProvider {
  basic(user: 'username', password: 'password'): string;
}

export interface DavClientConfig {
  readonly baseUrl: URL;
  readonly allowIcloudSubdomains: boolean;
  readonly serviceLabel: string;
}

export interface DavResponse {
  readonly status: number;
  readonly finalUrl: URL;
  readonly headers: Headers;
  readonly body: string;
}

function effectivePort(u: URL): string {
  if (u.port) return u.port;
  return u.protocol === 'https:' ? '443' : u.protocol === 'http:' ? '80' : '';
}

export function buildDavBaseUrl(host: string, basePath?: string): URL {
  const cleanHost = host.trim().toLowerCase().replace(/\.$/, '');
  if (!cleanHost) {
    throw new ModuleError('INVALID_INPUT', 'Server hostname is required.');
  }
  let p = (basePath ?? '/').trim() || '/';
  if (!p.startsWith('/')) p = `/${p}`;
  try {
    return new URL(`https://${cleanHost}${p}`);
  } catch {
    throw new ModuleError('INVALID_INPUT', 'Invalid server hostname or basePath.');
  }
}

export function validateDavTargetUrl(cfg: DavClientConfig, target: URL): void {
  if (target.username || target.password) {
    throw new ModuleError('UNAVAILABLE', `Unexpected credentials in ${cfg.serviceLabel} URL.`);
  }
  if (target.protocol !== 'https:' || effectivePort(target) !== '443') {
    throw new ModuleError('UNAVAILABLE', `Unexpected non-HTTPS redirect in ${cfg.serviceLabel}.`);
  }
  const baseHost = cfg.baseUrl.hostname.toLowerCase();
  const targetHost = target.hostname.toLowerCase();
  if (cfg.allowIcloudSubdomains && (baseHost === 'icloud.com' || baseHost.endsWith('.icloud.com'))) {
    if (targetHost === 'icloud.com' || targetHost.endsWith('.icloud.com')) return;
    throw new ModuleError('UNAVAILABLE', `Unexpected redirect outside iCloud in ${cfg.serviceLabel}.`);
  }
  if (targetHost !== baseHost) {
    throw new ModuleError('UNAVAILABLE', `Unexpected redirect outside configured ${cfg.serviceLabel} host.`);
  }
}

export function resolveDavHref(cfg: DavClientConfig, base: URL, href: string): URL {
  let joined: URL;
  try {
    joined = new URL(href.trim(), base);
  } catch {
    throw new ModuleError('UNAVAILABLE', `Invalid URL in ${cfg.serviceLabel} response.`);
  }
  validateDavTargetUrl(cfg, joined);
  return joined;
}

export function checkDavReadStatus(status: number, serviceLabel: string, resourceLabel: string): void {
  if ((status >= 200 && status < 300) || status === 207) return;
  if (status === 401 || status === 403) {
    throw new ModuleError('UNAUTHORIZED', `${serviceLabel} credentials were rejected.`);
  }
  if (status === 404) {
    throw new ModuleError('NOT_FOUND', `${resourceLabel} not found.`);
  }
  if (status === 412) {
    throw new ModuleError('CONFLICT', `${resourceLabel} changed elsewhere; re-read and try again.`);
  }
  if (status === 429) {
    throw new ModuleError('RATE_LIMITED', `${serviceLabel} rate limit exceeded.`);
  }
  throw new ModuleError('UNAVAILABLE', `${serviceLabel} returned HTTP ${status}.`);
}

export function checkDavWriteStatus(status: number, serviceLabel: string, resourceLabel: string): void {
  if (status >= 200 && status < 300) return;
  if (status === 412) {
    throw new ModuleError('CONFLICT', `${resourceLabel} changed elsewhere; re-read and try again.`);
  }
  if (status === 401) {
    throw new ModuleError('UNAUTHORIZED', `${serviceLabel} credentials were rejected.`);
  }
  if (status === 403) {
    throw new ModuleError('FORBIDDEN', `${serviceLabel} collection is read-only or write permission was denied.`);
  }
  if (status === 404) {
    throw new ModuleError('NOT_FOUND', `${resourceLabel} not found.`);
  }
  if (status === 429) {
    throw new ModuleError('RATE_LIMITED', `${serviceLabel} rate limit exceeded.`);
  }
  throw new ModuleError('UNAVAILABLE', `${serviceLabel} write failed with HTTP ${status}.`);
}

async function readBoundedText(resp: Response, serviceLabel: string): Promise<string> {
  const cl = resp.headers.get('content-length');
  if (cl !== null) {
    const parsed = Number(cl);
    if (Number.isFinite(parsed) && parsed > MAX_RESPONSE_BYTES) {
      await resp.body?.cancel().catch(() => {});
      throw new ModuleError('PAYLOAD_TOO_LARGE', `${serviceLabel} response exceeded 8 MiB limit.`);
    }
  }
  if (!resp.body) return '';
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > MAX_RESPONSE_BYTES) {
          await reader.cancel().catch(() => {});
          throw new ModuleError('PAYLOAD_TOO_LARGE', `${serviceLabel} response exceeded 8 MiB limit.`);
        }
        chunks.push(value);
      }
    }
  } catch (err) {
    if (err instanceof ModuleError) throw err;
    throw new ModuleError('UNAVAILABLE', `Failed to read ${serviceLabel} response.`);
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.byteLength;
  }
  try {
    return strictUtf8Decoder.decode(merged);
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(merged);
  }
}

export async function davSend(
  cfg: DavClientConfig,
  auth: DavAuthProvider,
  method: string,
  url: URL,
  opts: {
    readonly depth?: string;
    readonly contentType?: string;
    readonly ifMatch?: string;
    readonly ifNoneMatch?: string;
    readonly body?: string;
  } = {},
): Promise<DavResponse> {
  let currentUrl = new URL(url.href);
  validateDavTargetUrl(cfg, currentUrl);

  const authHeader = auth.basic('username', 'password');

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const headers: Record<string, string> = {
      authorization: authHeader,
    };
    if (opts.depth !== undefined) headers.depth = opts.depth;
    if (opts.contentType !== undefined) headers['content-type'] = opts.contentType;
    if (opts.ifMatch !== undefined) headers['if-match'] = opts.ifMatch;
    if (opts.ifNoneMatch !== undefined) headers['if-none-match'] = opts.ifNoneMatch;

    let resp: Response;
    try {
      resp = await fetch(currentUrl.href, {
        method,
        headers,
        ...(opts.body !== undefined ? { body: opts.body } : {}),
        redirect: 'manual',
      });
    } catch (err) {
      if (err instanceof ModuleError) throw err;
      throw new ModuleError('UNAVAILABLE', `Could not reach ${cfg.serviceLabel}.`);
    }

    const status = resp.status;
    if (status === 301 || status === 302 || status === 307 || status === 308) {
      const loc = resp.headers.get('location');
      if (loc) {
        await resp.body?.cancel().catch(() => {});
        currentUrl = resolveDavHref(cfg, currentUrl, loc);
        continue;
      }
    }

    const body = await readBoundedText(resp, cfg.serviceLabel);
    return { status, finalUrl: currentUrl, headers: resp.headers, body };
  }

  throw new ModuleError('UNAVAILABLE', `Too many redirects from ${cfg.serviceLabel}.`);
}

export function davPropfind(
  cfg: DavClientConfig,
  auth: DavAuthProvider,
  url: URL,
  depth: string,
  body: string,
): Promise<DavResponse> {
  return davSend(cfg, auth, 'PROPFIND', url, {
    depth,
    contentType: 'application/xml; charset=utf-8',
    body,
  });
}

export function davReport(
  cfg: DavClientConfig,
  auth: DavAuthProvider,
  url: URL,
  depth: string | undefined,
  body: string,
): Promise<DavResponse> {
  return davSend(cfg, auth, 'REPORT', url, {
    depth,
    contentType: 'application/xml; charset=utf-8',
    body,
  });
}
