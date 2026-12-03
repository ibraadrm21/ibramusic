import { createAuthClient } from "@neondatabase/auth";
import { SupabaseAuthAdapter } from "@neondatabase/auth/vanilla/adapters";
import { supabase } from "./supabaseClient";

const neonAuthUrl = import.meta.env.DEV
  ? import.meta.env.VITE_NEON_LOCAL_AUTH_URL
  : import.meta.env.VITE_ENABLE_NEON_PREVIEW === "true" && import.meta.env.VITE_VERCEL_ENV === "preview"
    ? import.meta.env.VITE_NEON_AUTH_URL
    : undefined;

export const neonAuth = neonAuthUrl
  ? createAuthClient(neonAuthUrl, { adapter: SupabaseAuthAdapter() })
  : undefined;

export const accountAuth = neonAuth ?? supabase.auth;
