import { describe, expect, it } from 'vitest';
import serverSource from '../../server.js?raw';
import indexHtml from '../../index.html?raw';
import serviceWorkerSource from '../../public/sw.js?raw';
import dbIndexSource from './db/index.ts?raw';
import { readRuntimeEnv, resolveSupabaseConfig } from './db/runtime-env';

/**
 * Regression coverage for the "On-device mode" bug: Vite inlines VITE_* values
 * at build time, but the production image is built without the deployment's
 * environment, so the bundle must receive its Supabase config at runtime.
 */
describe('runtime Supabase configuration', () => {
  describe('resolveSupabaseConfig', () => {
    const runtime = { url: 'https://runtime.supabase.co', anonKey: 'runtime-key' };
    const build = { url: 'https://build.supabase.co', anonKey: 'build-key' };

    it('prefers the runtime config served by the server', () => {
      expect(resolveSupabaseConfig(runtime, build)).toEqual({
        url: 'https://runtime.supabase.co',
        anonKey: 'runtime-key',
        configured: true,
      });
    });

    it('falls back to build-time values when the server has none (npm run dev)', () => {
      expect(resolveSupabaseConfig({}, build)).toEqual({
        url: 'https://build.supabase.co',
        anonKey: 'build-key',
        configured: true,
      });
    });

    it('does not let a blank runtime value mask a build-time value', () => {
      const config = resolveSupabaseConfig({ url: '   ', anonKey: '' }, build);
      expect(config.url).toBe('https://build.supabase.co');
      expect(config.anonKey).toBe('build-key');
    });

    it('trims surrounding whitespace from both sources', () => {
      const config = resolveSupabaseConfig(
        { url: '  https://runtime.supabase.co  ', anonKey: '\tkey\n' },
        {},
      );
      expect(config).toEqual({
        url: 'https://runtime.supabase.co',
        anonKey: 'key',
        configured: true,
      });
    });

    it('is unconfigured when either value is missing', () => {
      expect(resolveSupabaseConfig({ url: 'https://only-url.supabase.co' }, {}).configured).toBe(
        false,
      );
      expect(resolveSupabaseConfig({ anonKey: 'only-key' }, {}).configured).toBe(false);
      expect(resolveSupabaseConfig({}, {}).configured).toBe(false);
    });

    it('tolerates a missing runtime source', () => {
      expect(resolveSupabaseConfig(null, build).configured).toBe(true);
      expect(resolveSupabaseConfig(undefined, undefined).configured).toBe(false);
    });
  });

  it('reads nothing from the window outside a browser', () => {
    expect(readRuntimeEnv()).toEqual({});
  });
});

describe('runtime config is wired end to end', () => {
  it('serves /config.js from the deployment environment', () => {
    expect(serverSource).toContain("pathname === '/config.js'");
    expect(serverSource).toContain('process.env.VITE_SUPABASE_URL');
    expect(serverSource).toContain('process.env.VITE_SUPABASE_ANON_KEY');
    expect(serverSource).toContain('window.__TURFXI_ENV__');
    // A stale config would point the app at the wrong project.
    expect(serverSource).toContain("'cache-control': 'no-store, must-revalidate'");
    // The dynamic route must win over the dist/ static lookup.
    expect(serverSource.indexOf("pathname === '/config.js'")).toBeLessThan(
      serverSource.indexOf('readIfExists(join(ROOT, relative))'),
    );
  });

  it('loads the config before the app bundle', () => {
    expect(indexHtml).toContain('<script src="/config.js"></script>');
    expect(indexHtml.indexOf('/config.js')).toBeLessThan(indexHtml.indexOf('/src/main.tsx'));
  });

  it('resolves the adapter from runtime config first, build-time second', () => {
    expect(dbIndexSource).toContain('resolveSupabaseConfig(readRuntimeEnv()');
    expect(dbIndexSource).toContain('import.meta.env.VITE_SUPABASE_URL');
    expect(dbIndexSource).toContain('import.meta.env.VITE_SUPABASE_ANON_KEY');
    expect(dbIndexSource).toContain('config.configured');
    expect(dbIndexSource).toContain('createSupabaseAdapter(config.url, config.anonKey)');
  });

  it('keeps the service worker from caching the runtime config', () => {
    expect(serviceWorkerSource).toContain("url.pathname === '/config.js'");
    expect(serviceWorkerSource).toContain("const CACHE = 'turfxi-v2'");
    expect(serviceWorkerSource).toContain('request.mode === \'navigate\'');
  });
});
