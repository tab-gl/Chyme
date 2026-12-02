/**
 * HTTP plumbing shared by the provider adapters: endpoint resolution, a
 * bounded body reader for provider responses, and the server-sent events
 * reader the streams use.
 */

import { DefaultLimits } from './types';

/**
 * ResolveEndpoint joins a provider base URL with a path.
 *
 * The base URL's own path is a directory: the result is the base URL's path
 * with the given path appended. A path that tries to walk out of that
 * directory — one that begins with a scheme, a host, or a parent reference —
 * is refused, so a provider path can never leave the provider's API.
 */
export function resolveEndpoint(base: string, path: string): string {
  const baseURL = new URL(base.replace(/\/+$/, ''));
  if (baseURL.protocol !== 'https:' && baseURL.protocol !== 'http:') {
    throw new Error('chyme: the provider base URL has no usable scheme');
  }
  if (!baseURL.host) {
    throw new Error('chyme: the provider base URL has no host');
  }
  if (path.startsWith('//')) {
    throw new Error('chyme: the provider path must be relative');
  }
  const trimmed = path.replace(/^\/+/, '');
  if (!trimmed) {
    throw new Error('chyme: the provider path is empty');
  }
  if (trimmed.includes('..')) {
    throw new Error("chyme: the provider path may not leave the provider's API");
  }
  const joined = `${baseURL.pathname.replace(/\/+$/, '')}/${trimmed}`;
  return `${baseURL.protocol}//${baseURL.host}${encodePath(joined)}`;
}

/** Re-encode each path segment, preserving already-safe characters and colons. */
function encodePath(path: string): string {
  const segments = path.split('/');
  return segments
    .map((segment) => {
      // Segments that are already percent-encoded arrive encoded from the
      // caller (url.PathEscape); leave the % signs alone.
      if (/[;:@&=+$,]/.test(segment) || segment.includes('%')) {
        return segment;
      }
      return encodeURIComponent(segment);
    })
    .join('/');
}

/**
 * Read a provider response body with a hard byte cap.
 *
 * Returns the body and whether it was truncated. A provider that ignores
 * its own limits must not be able to exhaust the Worker's memory.
 */
export async function readBounded(
  response: Response,
  limit: number,
): Promise<{ body: string; truncated: boolean }> {
  const cap = limit > 0 ? limit : DefaultLimits.maxResponseBytes;
  if (!response.body) return { body: '', truncated: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  let truncated = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        received += value.byteLength;
        if (received > cap) {
          truncated = true;
          break;
        }
        chunks.push(value);
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // best effort: the connection is being torn down either way
    }
  }
  const out = new Uint8Array(received > cap ? cap : received);
  let offset = 0;
  for (const chunk of chunks) {
    if (offset >= out.byteLength) break;
    const take = Math.min(chunk.byteLength, out.byteLength - offset);
    out.set(chunk.subarray(0, take), offset);
    offset += take;
  }
  return { body: new TextDecoder().decode(out), truncated };
}

/** A raw server-sent event. */
export interface RawSSEEvent {
  /** The event name, when the provider sets one. */
  name: string;
  /** The concatenated data payload. */
  data: string;
}

/**
 * Reads a server-sent events stream.
 *
 * The reading is incremental: each `next()` call returns the next event,
 * or null at the end of the stream. Lines are read until a blank line
 * ends an event; `data:` lines are concatenated with a newline and comment
 * lines are ignored. A line longer than 1 MiB ends the stream with an
 * error rather than allocating without limit.
 */
export class SSEReader {
  private pendingText = '';
  private decoder = new TextDecoder();
  private reader: ReadableStreamDefaultReader<Uint8Array> | null;
  private done = false;
  private pending: RawSSEEvent[] = [];

  constructor(body: ReadableStream<Uint8Array> | null) {
    this.reader = body ? body.getReader() : null;
  }

  /** Cancel the underlying body. */
  async close(): Promise<void> {
    this.done = true;
    if (this.reader) {
      try {
        await this.reader.cancel();
      } catch {
        // best effort
      }
      this.reader = null;
    }
  }

  /** Returns the next event, or null at the end of the stream. */
  async next(): Promise<RawSSEEvent | null> {
    for (;;) {
      const queued = this.pending.shift();
      if (queued) return queued;
      if (this.done) return null;

      const chunk = await this.readChunk();
      if (chunk === null) {
        this.done = true;
        if (this.pendingText.trim()) {
          const event = parseEventBlock(this.pendingText);
          if (event) this.pending.push(event);
        }
        this.pendingText = '';
        continue;
      }
      // stream:true keeps a multibyte character split across chunks intact.
      this.pendingText += this.decoder.decode(chunk, { stream: true });
      this.parseBuffered();
    }
  }

  private async readChunk(): Promise<Uint8Array | null> {
    if (!this.reader) return null;
    try {
      const { done, value } = await this.reader.read();
      if (done) return null;
      return value ?? null;
    } catch {
      return null;
    }
  }

  private parseBuffered(): void {
    for (;;) {
      const separator = findBlankLine(this.pendingText);
      if (!separator) {
        if (this.pendingText.length > MAX_SSE_LINE * 4) {
          throw new Error('chyme: the event stream carried an unbounded line');
        }
        return;
      }
      const block = this.pendingText.slice(0, separator.index);
      this.pendingText = this.pendingText.slice(separator.index + separator.length);
      const event = parseEventBlock(block);
      if (event) this.pending.push(event);
    }
  }
}

const MAX_SSE_LINE = 1 << 20;

function findBlankLine(text: string): { index: number; length: number } | null {
  const lf = text.indexOf('\n\n');
  const crlf = text.indexOf('\r\n\r\n');
  if (crlf !== -1 && (lf === -1 || crlf < lf)) {
    return { index: crlf, length: 4 };
  }
  if (lf !== -1) {
    return { index: lf, length: 2 };
  }
  return null;
}

function parseEventBlock(block: string): RawSSEEvent | null {
  let name = '';
  let data = '';
  let seen = false;
  let dataLines = 0;

  for (const rawLine of block.split(/\r?\n/)) {
    const line = rawLine.replace(/\r$/, '');
    if (line === '') continue;
    if (line.startsWith(':')) continue;

    const cut = line.indexOf(':');
    let field = line;
    let value = '';
    if (cut !== -1) {
      field = line.slice(0, cut);
      value = line.slice(cut + 1).replace(/^ /, '');
    }

    switch (field) {
      case 'event':
        name += value;
        seen = true;
        break;
      case 'data':
        if (dataLines > 0) data += '\n';
        data += value;
        dataLines += 1;
        seen = true;
        break;
      default:
        break;
    }
    if (line.length > MAX_SSE_LINE) {
      throw new Error('chyme: the event stream carried an unbounded line');
    }
  }

  if (!seen) return null;
  return { name, data };
}

/**
 * Perform a provider call, following redirects only onto the provider's own
 * host. A redirect to another host is refused: the request carries the
 * developer's credential, and it must never leave the provider.
 *
 * Bodies are JSON strings built by the adapters, so they can be replayed
 * for a same-host redirect.
 */
export async function fetchSameHost(
  url: string,
  init: RequestInit,
  maxRedirects = 3,
): Promise<Response> {
  const origin = new URL(url);
  let current = url;
  for (let redirects = 0; ; redirects++) {
    const response = await fetch(current, { ...init, redirect: 'manual' });
    const status = response.status;
    if (status < 300 || status >= 400) {
      return response;
    }
    const location = response.headers.get('Location');
    if (!location) return response;
    if (redirects >= maxRedirects) {
      throw new Error('chyme: the provider redirected too many times');
    }
    const next = new URL(location, current);
    if (
      next.protocol !== origin.protocol ||
      next.host.toLowerCase() !== origin.host.toLowerCase()
    ) {
      throw new Error('chyme: the provider redirected to another host');
    }
    current = next.toString();
  }
}
