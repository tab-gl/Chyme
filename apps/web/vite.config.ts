import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { wgslVitePlugin } from '@vgpu/wgsl/loader-vite';

/**
 * The dev server proxies the API routes to the Go service so the browser
 * talks to a single origin. The proxy target is read from the environment so
 * a developer can point the frontend at a remote API without editing code.
 */
const apiTarget = process.env.CHYME_API_PROXY ?? 'http://localhost:8080';

/**
 * Hosts the dev server answers to. Vite blocks unknown hosts to stop DNS
 * rebinding, so a shared preview host has to be listed. The default covers
 * the sandbox preview domain; a developer can add their own with
 * CHYME_VITE_ALLOWED_HOSTS.
 */
const allowedHosts = (process.env.CHYME_VITE_ALLOWED_HOSTS ?? '.e2b.app')
  .split(',')
  .map((host) => host.trim())
  .filter((host) => host.length > 0);

export default defineConfig({
  plugins: [react(), tailwindcss(), wgslVitePlugin()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    allowedHosts,
    proxy: {
      '/v1': { target: apiTarget, changeOrigin: true },
      '/healthz': { target: apiTarget, changeOrigin: true },
      '/readyz': { target: apiTarget, changeOrigin: true },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: true,
    rolldownOptions: {
      output: {
        // The animation libraries change far less often than the
        // application does, so they are split into their own chunks and
        // stay in the browser's cache between releases.
        codeSplitting: {
          groups: [
            {
              name: 'animation',
              test: /node_modules[\\/](gsap|@gsap|lenis|motion|framer-motion|motion-dom|motion-utils)[\\/]/,
              priority: 20,
            },
            {
              name: 'design-system',
              test: /node_modules[\\/]@astryxdesign[\\/]/,
              priority: 10,
            },
          ],
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
