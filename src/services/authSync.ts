import { supabase } from "./supabaseClient";
import { accountAuth, neonAuth } from "./accountAuth";
import { libraryChunkSize, libraryUploadChunks } from "./neonLibraryProtocol";

import { equalLibraryData, mergeLibrary, type Library } from "./librarySync";

export async function syncLibrary(
  userId: string,
  local: Library,
  base: Partial<Library> | null,
): Promise<{ library: Library; remoteBase: Library }> {
  const signal = AbortSignal.timeout(neonAuth ? 120_000 : 15_000);
  if (neonAuth) {
    const token = await neonAuth.getJWTToken(false);
    if (!token) throw new Error("Sign in to sync your library.");
    const headers = { Authorization: `Bearer ${token}` };
    const endpoint = "/api/neon-library";
    const assertSuccess = async (response: Response) => {
      if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? "Library sync is unavailable");
    };
    for (let attempt = 0; attempt < 3; attempt++) {
      const read = await fetch(endpoint, { headers, signal });
      await assertSuccess(read);
      const metadata: { size: number; updated_at: string | null } | null = await read.json();
      const downloaded: string[] = [];
      let changed = false;
      for (let offset = 0; metadata && offset < metadata.size && !changed; offset += libraryChunkSize * 4) {
        const offsets = Array.from({ length: Math.min(4, Math.ceil((metadata.size - offset) / libraryChunkSize)) },
          (_, index) => offset + index * libraryChunkSize);
        const responses = await Promise.all(offsets.map(part => {
          const params = new URLSearchParams({ offset: String(part) });
          if (metadata.updated_at !== null) params.set("version", metadata.updated_at);
          return fetch(endpoint + "?" + params, { headers, signal });
        }));
        changed = responses.some(response => response.status === 409);
        if (!changed) downloaded.push(...await Promise.all(responses.map(async response => {
          await assertSuccess(response);
          return response.text();
        })));
      }
      if (changed) continue;
      const remote = metadata ? JSON.parse(downloaded.join("")) as Library : null;
      const merged = mergeLibrary(base ?? {}, local, remote ?? {});
      if (remote && (!base || equalLibraryData(merged, remote))) {
        return { library: merged, remoteBase: remote };
      }
      const upload = endpoint + "?upload=" + crypto.randomUUID();
      const chunks = libraryUploadChunks(JSON.stringify(merged));
      for (let first = 0; first < chunks.length; first += 4) {
        await Promise.all(chunks.slice(first, first + 4).map(async (body, index) => {
          const response = await fetch(upload + "&index=" + (first + index), { method: "PUT", headers, signal, body });
          await assertSuccess(response);
        }));
      }
      const write = await fetch(upload, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({ chunks: chunks.length, exists: Boolean(metadata), updated_at: metadata?.updated_at ?? null }),
      });
      if (write.ok) return { library: merged, remoteBase: merged };
      if (write.status !== 409) await assertSuccess(write);
    }
    throw new Error("La biblioteca se está modificando en otro dispositivo. Vuelve a intentarlo.");
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data, error } = await supabase.from("user_sync").select("data, updated_at").eq("id", userId).abortSignal(signal).maybeSingle();
    if (error) throw error;
    const merged = mergeLibrary(base ?? {}, local, data?.data ?? {});
    if (data && equalLibraryData(merged, data.data)) return { library: merged, remoteBase: merged };

    const updatedAt = new Date(Math.max(Date.now(), (Date.parse(data?.updated_at ?? "") || 0) + 1)).toISOString();
    if (!data) {
      const result = await supabase.from("user_sync").insert({ id: userId, updated_at: updatedAt, data: merged }).abortSignal(signal);
      if (!result.error) return { library: merged, remoteBase: merged };
      if (result.error.code !== "23505") throw result.error;
    } else {
      const query = supabase.from("user_sync").update({ data: merged, updated_at: updatedAt }).eq("id", userId);
      const result = await (data.updated_at ? query.eq("updated_at", data.updated_at) : query.is("updated_at", null)).select("id").abortSignal(signal).maybeSingle();
      if (result.error) throw result.error;
      if (result.data) return { library: merged, remoteBase: merged };
    }
  }
  throw new Error("La biblioteca se está modificando en otro dispositivo. Vuelve a intentarlo.");
}

export async function sendPasswordReset(email: string) {
  const redirect = new URL(window.location.pathname, window.location.origin);
  if (neonAuth) redirect.searchParams.set("neonRecovery", "1");
  const { error } = await accountAuth.resetPasswordForEmail(email, {
    redirectTo: redirect.href,
  });
  if (error) throw error;
}

export async function updatePassword(password: string) {
  const url = new URL(window.location.href);
  const token = url.searchParams.get("token");
  if (neonAuth && url.searchParams.has("neonRecovery") && token) {
    const { error } = await neonAuth.getBetterAuthInstance().resetPassword({ token, newPassword: password });
    if (error) throw error;
    url.searchParams.delete("neonRecovery");
    url.searchParams.delete("token");
    window.history.replaceState(null, "", url);
    return;
  }
  const { error } = await accountAuth.updateUser({ password });
  if (error) throw error;
}

export async function resendConfirmation(email: string) {
  if (neonAuth) {
    const { error } = await neonAuth.getBetterAuthInstance().emailOtp.sendVerificationOtp({
      email,
      type: "email-verification",
    });
    if (error) throw error;
    return;
  }
  const { error } = await accountAuth.resend({ email, type: "signup" });
  if (error) throw error;
}

export async function verifyEmailCode(email: string, otp: string) {
  if (!neonAuth) throw new Error("Email verification codes are unavailable.");
  const { error } = await neonAuth.getBetterAuthInstance().emailOtp.verifyEmail({ email, otp });
  if (error) throw error;
  const { data } = await neonAuth.getSession({ forceFetch: true });
  return data.session?.user ?? null;
}

/**
 * Sign up a new user with email and password.
 */
export async function signUp(email: string, password: string) {
  const { data, error } = await accountAuth.signUp({
    email,
    password,
    ...(neonAuth ? { options: { emailRedirectTo: window.location.origin } } : {}),
  });
  if (error) throw error;
  return data;
}

/**
 * Sign in an existing user with email and password.
 */
export async function signIn(email: string, password: string) {
  const { data, error } = await accountAuth.signInWithPassword({
    email,
    password,
  });
  if (error) throw error;
  return data;
}

/**
 * Sign out the current user.
 */
export async function signOut() {
  const { error } = await accountAuth.signOut();
  if (error) throw error;
}

export async function updateAccountProfile(patch: { name?: string; image?: string }) {
  if (neonAuth) {
    const { error } = await neonAuth.getBetterAuthInstance().updateUser(patch);
    if (error) throw error;
    const result = await neonAuth.getSession({ forceFetch: true });
    if (result.error) throw result.error;
    const user = result.data.session?.user;
    if (!user) throw new Error("Sign in again to update your profile.");
    return user;
  }
  const { data, error } = await accountAuth.updateUser({
    data: {
      ...(patch.name !== undefined ? { username: patch.name } : {}),
      ...(patch.image !== undefined ? { avatar_url: patch.image } : {}),
    },
  });
  if (error) throw error;
  return data.user;
}

/**
 * Fetch the current session.
 */
export async function getSession() {
  const { data: { session }, error } = await accountAuth.getSession();
  if (error) throw error;
  return session;
}
