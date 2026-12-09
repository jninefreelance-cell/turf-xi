import type { DataAdapter } from './types';
import { localAdapter } from './local';
import { createSupabaseAdapter } from './supabase';
import { readRuntimeEnv, resolveSupabaseConfig } from './runtime-env';

/**
 * Supabase settings reach the browser two ways:
 *  - `window.__TURFXI_ENV__`, emitted by the Node server at /config.js from the
 *    deployment's environment variables (this is how production is configured),
 *  - `import.meta.env.VITE_*`, inlined by Vite from a local .env file (dev).
 * The runtime value wins; see resolveSupabaseConfig for the precedence rules.
 */
const config = resolveSupabaseConfig(readRuntimeEnv(), {
  url: import.meta.env.VITE_SUPABASE_URL,
  anonKey: import.meta.env.VITE_SUPABASE_ANON_KEY,
});

/**
 * Supabase is used when a project URL and anon key are configured. Otherwise the
 * app runs on-device so every screen stays usable before the project is wired up.
 * Both adapters satisfy the same contract, so no screen needs to change.
 */
export const supabaseConfigured = config.configured;

export const adapter: DataAdapter = config.configured
  ? createSupabaseAdapter(config.url, config.anonKey)
  : localAdapter;

export type { DataAdapter } from './types';
