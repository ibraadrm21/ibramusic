import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = "https://nkhonqrseaymilneurgj.supabase.co";
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5raG9ucXJzZWF5bWlsbmV1cmdqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODE1NDQ1NTgsImV4cCI6MjA5NzEyMDU1OH0.zdzwopG3BXoTmqzuoEPQ0FcsBUhmjgrgMirWZFTZcPo";

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    storage: window.localStorage,
    storageKey: (import.meta.env.DEV && import.meta.env.VITE_NEON_LOCAL_AUTH_URL) ||
      (import.meta.env.VITE_ENABLE_NEON_PREVIEW === "true" && import.meta.env.VITE_VERCEL_ENV === "preview" && import.meta.env.VITE_NEON_AUTH_URL)
      ? "ibramusic-neon-legacy-guest"
      : undefined,
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});
