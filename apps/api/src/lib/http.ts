/**
 * HTTP helpers shared by every route: the JSON writer, the single error
 * envelope, and the request context type.
 */

import type { Context } from 'hono';

import type { Principal } from '../auth/index';

/** The request-scoped values every Chyme route may read. */
export interface AppVariables {
  requestId: string;
  /** The verified caller, set by the auth middleware on protected routes. */
  principal?: Principal;
}

/** Any Hono context that carries Chyme's variables. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AppContext = Context<any, any>;

export interface ErrorBody {
  code: string;
  message: string;
  request_id?: string;
}

export interface ErrorEnvelope {
  error: ErrorBody;
}

/** Write a JSON response with the given status. */
export function writeJSON(c: AppContext, status: number, payload: unknown): Response {
  return c.json(payload, status as never);
}

/**
 * Write the standard error envelope.
 *
 * The message must never contain secrets, tokens, provider payloads, or
 * anything else that would leak provider internals to a client.
 */
export function writeError(c: AppContext, status: number, code: string, message: string): Response {
  const requestId = c.get('requestId');
  const body: ErrorEnvelope = {
    error: {
      code,
      message,
      ...(requestId ? { request_id: requestId } : {}),
    },
  };
  return c.json(body, status as never);
}
