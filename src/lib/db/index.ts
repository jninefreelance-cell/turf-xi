import type { DataAdapter } from './types';
import { localAdapter } from './local';
import { createSupabaseAdapter } from './supabase';

const url = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() ?? '';
const anonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() ?? '';

/**
 * Supabase is used when a project URL and anon key are configured. Otherwise the
 * app runs on-device so every screen stays usable before the project is wired up.
 * Both adapters satisfy the same contract, so no screen needs to change.
 */
export const supabaseConfigured = url.length > 0 && anonKey.length > 0;

export const adapter: DataAdapter = supabaseConfigured
  ? createSupabaseAdapter(url, anonKey)
  : localAdapter;

export type { DataAdapter } from './types';
