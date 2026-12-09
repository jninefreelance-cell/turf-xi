export interface SupabaseConfigSource {
  url?: string | null;
  anonKey?: string | null;
}

export interface SupabaseConfig {
  url: string;
  anonKey: string;
  configured: boolean;
}

function pick(
  runtimeValue: string | null | undefined,
  buildValue: string | null | undefined,
): string {
  const fromRuntime = (runtimeValue ?? '').trim();
  if (fromRuntime.length > 0) return fromRuntime;
  return (buildValue ?? '').trim();
}

/**
 * Resolves the Supabase settings the app should use.
 *
 * The runtime source (served by the Node server at /config.js from the
 * deployment's environment) wins over the build-time VITE_* values, because a
 * production image is built without the deployment's environment variables and
 * Vite inlines those at build time. Build-time values remain the fallback for
 * `npm run dev`, where /config.js does not exist.
 *
 * A blank runtime value never masks a build-time value, so a bundle built with
 * VITE_* set still works when the server has no environment configured.
 */
export function resolveSupabaseConfig(
  runtime: SupabaseConfigSource | null | undefined,
  build: SupabaseConfigSource | null | undefined,
): SupabaseConfig {
  const url = pick(runtime?.url, build?.url);
  const anonKey = pick(runtime?.anonKey, build?.anonKey);
  return { url, anonKey, configured: url.length > 0 && anonKey.length > 0 };
}

/** Reads the config script emitted by the server before the app bundle runs. */
export function readRuntimeEnv(): SupabaseConfigSource {
  if (typeof window === 'undefined') return {};
  const candidate = (window as unknown as { __TURFXI_ENV__?: SupabaseConfigSource })
    .__TURFXI_ENV__;
  return candidate && typeof candidate === 'object' ? candidate : {};
}
