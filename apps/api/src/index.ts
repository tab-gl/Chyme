/**
 * The Cloudflare Worker entry point of the Chyme API.
 *
 * The application is built once per Worker environment (bindings are stable
 * for the lifetime of an isolate) and cached. A misconfigured deployment
 * fails closed: every route answers `500 service_misconfigured` and the
 * configuration error is logged once per cold start.
 */

import { createApp, type AppEnv } from './app';
import { runKeepalive } from './keepalive';
import type { Bindings } from './env';

interface CacheEntry {
  env: Bindings;
  app: ReturnType<typeof createApp>;
}

let cache: CacheEntry | null = null;

const getApp = (env: Bindings): ReturnType<typeof createApp> => {
  if (!cache || cache.env !== env) {
    cache = { env, app: createApp(env) };
  }
  return cache.app;
};

export default {
  async fetch(request: Request, env: Bindings, ctx: ExecutionContext): Promise<Response> {
    const app = getApp(env);
    return app.fetch(request, env, ctx);
  },
  // Free-tier keepalive, mirroring the edge runtime this service replaces.
  async scheduled(controller: ScheduledController, env: Bindings): Promise<void> {
    // eslint-disable-next-line no-console -- keeps the cron visible in the Worker logs.
    console.log(JSON.stringify({ msg: 'chyme: keepalive tick', cron: controller.cron }));
    await runKeepalive(env);
  },
} satisfies ExportedHandler<Bindings, AppEnv>;
