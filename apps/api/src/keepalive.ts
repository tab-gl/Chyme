/**
 * Free-tier keepalive: a read-only ping of the Supabase REST endpoint.
 *
 * The dedicated `chyme` project runs on Supabase's free plan, which pauses
 * the database after a period without activity. The hand-written edge
 * runtime owned this job; it follows the port here so the keepalive
 * survives the runtime cutover. Exactly as before: one read-only request,
 * no credentials in logs, and a failure is logged — never thrown.
 */

import { loadConfig, type Bindings } from './env';

export const KEEPALIVE_TIMEOUT_MS = 4_000;

type KeepaliveFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

export async function runKeepalive(
  env: Bindings,
  fetchFn: KeepaliveFetch = (input, init) => fetch(input, init),
): Promise<boolean> {
  let config;
  try {
    config = loadConfig(env);
  } catch (error) {
    console.warn(
      JSON.stringify({
        msg: 'chyme: keepalive skipped — configuration is invalid',
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return false;
  }

  if (!config.supabaseUrl || !config.supabaseServiceRoleKey) {
    console.warn(JSON.stringify({ msg: 'chyme: keepalive skipped — supabase is not configured' }));
    return false;
  }

  try {
    const response = await fetchFn(`${config.supabaseUrl}/rest/v1/users?select=id&limit=1`, {
      headers: {
        apikey: config.supabaseServiceRoleKey,
        Authorization: `Bearer ${config.supabaseServiceRoleKey}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(KEEPALIVE_TIMEOUT_MS),
    });
    if (!response.ok) {
      console.error(JSON.stringify({ msg: 'chyme: keepalive failed', status: response.status }));
      return false;
    }
    // eslint-disable-next-line no-console -- the success signal is the cron's purpose.
    console.log(JSON.stringify({ msg: 'chyme: keepalive succeeded' }));
    return true;
  } catch (error) {
    console.error(
      JSON.stringify({
        msg: 'chyme: keepalive failed',
        error: error instanceof Error ? error.message : 'unknown_error',
      }),
    );
    return false;
  }
}
