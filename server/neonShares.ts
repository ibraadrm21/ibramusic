import type { NeonQueryFunction } from "@neondatabase/serverless";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

export function createSharesHandler(sql: NeonQueryFunction<false, false>, getSubject: (request: Request) => Promise<string | null>) {
  return async (request: Request) => {
    const params = new URL(request.url).searchParams;
    const action = params.get("action");
    try {
      const subject = await getSubject(request);
      const [account] = subject ? await sql`
        select id from neon_auth."user" where id = ${subject} and "emailVerified" and banned is not true
      ` : [];
      const id = params.get("id");
      const user = account?.id ?? null;
      if (request.method === "GET" && action === "search") {
        const search = params.get("q")?.trim().slice(0, 200);
        return json(search ? await sql`
          select id, name, cover_url, tracks from ibramusic_private.playlist_shares
          where visibility = 'public' and strpos(lower(name), lower(${search})) > 0 order by updated_at desc limit 20
        ` : []);
      }
      if (request.method === "GET" && action === "legacy-search") {
        const search = params.get("q")?.trim().slice(0, 200);
        return json(search ? await sql`
          select id, playlist_id, name, tracks, cover_url, username from supabase_import.public_playlists
          where strpos(lower(name), lower(${search})) > 0 order by updated_at desc limit 30
        ` : []);
      }
      if (request.method === "GET" && action === "read" && id && uuid.test(id)) {
        const [row] = await sql`
          select s.id, s.name, s.tracks, s.cover_url, s.revision,
            coalesce(s.owner_id = ${user}, false) as is_owner,
            (coalesce(s.owner_id = ${user}, false) or editor.user_id is not null) as can_edit,
            case when s.owner_id = ${user} or editor.user_id is not null then s.modified_by end as modified_by
          from ibramusic_private.playlist_shares s
          left join ibramusic_private.playlist_editors editor on editor.share_id = s.id and editor.user_id = ${user}
          where s.id = ${id} and (s.visibility in ('link', 'public') or s.owner_id = ${user} or editor.user_id is not null)
        `;
        return row ? json(row) : json({ error: "Playlist is unavailable" }, 404);
      }
      if (!user) return json({ error: "Verified sign-in required" }, 401);
      if (request.method === "GET" && action === "manage") {
        const [row] = await sql`
          select id, visibility from ibramusic_private.playlist_shares where owner_id = ${user} and playlist_id = ${params.get("playlist")}
        `;
        return json(row ?? null);
      }
      if (request.method !== "POST") return json({ error: "Invalid share action" }, 400);
      const body = await request.json().catch(() => null) as Record<string, unknown> | null;
      if (!body) return json({ error: "Invalid request" }, 400);
      if (action === "create" && typeof body.playlistId === "string" && typeof body.name === "string" &&
          typeof body.cover === "string" && ["private", "link", "public"].includes(String(body.visibility)) && Array.isArray(body.tracks)) {
        const [row] = await sql`
          insert into ibramusic_private.playlist_shares (owner_id, playlist_id, name, tracks, cover_url, visibility, modified_by)
          values (${user}, ${body.playlistId}, ${body.name.trim()}, ${JSON.stringify(body.tracks)}::jsonb, ${body.cover}, ${body.visibility}, ${user})
          on conflict (owner_id, playlist_id) do update set visibility = excluded.visibility returning id, visibility
        `;
        return json(row);
      }
      if (!id || !uuid.test(id)) return json({ error: "Invalid share identifier" }, 400);
      if (action === "visibility" && ["private", "link", "public"].includes(String(body.visibility))) {
        const [row] = await sql`
          update ibramusic_private.playlist_shares set visibility = ${body.visibility} where id = ${id} and owner_id = ${user} returning id, visibility
        `;
        return row ? json(row) : json({ error: "Playlist is unavailable" }, 404);
      }
      if (action === "revoke") {
        await sql`delete from ibramusic_private.playlist_shares where id = ${id} and owner_id = ${user}`;
        return json({ revoked: true });
      }
      if (action === "editor" && typeof body.email === "string" && typeof body.allow === "boolean") {
        const [target] = await sql`
          select account.id from neon_auth."user" account join ibramusic_private.playlist_shares share
            on share.id = ${id} and share.owner_id = ${user}
          where lower(account.email) = lower(${body.email.trim()}) and account."emailVerified" and account.banned is not true
        `;
        if (!target) return json({ error: "Collaborator is unavailable" }, 404);
        if (body.allow) await sql`insert into ibramusic_private.playlist_editors values (${id}, ${target.id}) on conflict do nothing`;
        else await sql`delete from ibramusic_private.playlist_editors where share_id = ${id} and user_id = ${target.id}`;
        return json({ saved: true });
      }
      if (action === "edit" && typeof body.name === "string" && Array.isArray(body.tracks) && Number.isSafeInteger(body.revision)) {
        const [row] = await sql`
          update ibramusic_private.playlist_shares s
          set name = ${body.name.trim()}, tracks = ${JSON.stringify(body.tracks)}::jsonb,
              modified_by = ${user}, revision = revision + 1, updated_at = now()
          where s.id = ${id} and s.revision = ${body.revision} and (s.owner_id = ${user} or exists (
            select 1 from ibramusic_private.playlist_editors editor where editor.share_id = s.id and editor.user_id = ${user}
          )) returning revision
        `;
        return row ? json(row.revision) : json({ error: "Could not save this revision" }, 409);
      }
      return json({ error: "Invalid share action" }, 400);
    } catch {
      return json({ error: "Sharing is unavailable" }, 503);
    }
  };
}
