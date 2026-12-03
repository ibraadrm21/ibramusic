import { neon } from "@neondatabase/serverless";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { libraryChunkSize } from "../src/services/neonLibraryProtocol.js";
import { createSharesHandler } from "./neonShares.js";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const headers = { "Cache-Control": "no-store" };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers });

export function createNeonHandlers(authUrl: string, databaseUrl: string) {
  const sql = neon(databaseUrl);
  const jwks = createRemoteJWKSet(new URL(authUrl.replace(/\/$/, "") + "/.well-known/jwks.json"));

  async function featured(request: Request) {
    if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
    try {
      return json(await sql`select id, type, name, pfp, tracks from supabase_import.featured_content order by id`);
    } catch {
      return json({ error: "Featured content is unavailable" }, 503);
    }
  }

  async function getSubject(request: Request) {
    const bearer = request.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
    if (!bearer) return null;
    try {
      const { payload } = await jwtVerify(bearer, jwks, { requiredClaims: ["sub", "exp"] });
      return payload.sub && uuid.test(payload.sub) ? payload.sub : null;
    } catch {
      return null;
    }
  }

  async function library(request: Request) {
    if (!["GET", "PUT", "POST"].includes(request.method)) return json({ error: "Method not allowed" }, 405);
    const subject = await getSubject(request);
    if (!subject) return json({ error: "Sign in required" }, 401);
    try {
      const [account] = await sql`
        select coalesce(ibramusic_private.claim_legacy_account(id::text), id) as owner_id
        from neon_auth."user"
        where id = ${subject} and "emailVerified" is true and banned is not true
      `;
      if (!account) return json({ error: "Verify your email to sync your library" }, 403);
      const owner = account.owner_id;
      const params = new URL(request.url).searchParams;
      if (request.method === "GET") {
        if (!params.has("offset")) {
          const [entry] = await sql`
            select length(data::text) as size, updated_at::text as updated_at
            from supabase_import.user_sync where id = ${owner}
          `;
          return json(entry ?? null);
        }
        const offset = Number(params.get("offset"));
        const updatedAt = params.get("version");
        if (!Number.isInteger(offset) || offset < 0 || offset % libraryChunkSize !== 0 ||
            (updatedAt !== null && !Number.isFinite(Date.parse(updatedAt)))) {
          return json({ error: "Invalid library range" }, 400);
        }
        const [entry] = await sql`
          select substr(data::text, ${offset + 1}, ${libraryChunkSize}) as payload
          from supabase_import.user_sync where id = ${owner}
            and updated_at is not distinct from ${updatedAt}::timestamptz
        `;
        return entry ? new Response(entry.payload, { headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" } })
          : json({ error: "Library changed during download" }, 409);
      }

      const uploadId = params.get("upload");
      if (!uploadId || !uuid.test(uploadId)) return json({ error: "Invalid upload identifier" }, 400);
      if (request.method === "PUT") {
        const index = Number(params.get("index"));
        if (!params.has("index") || !Number.isInteger(index) || index < 0 || index >= 64) {
          return json({ error: "Invalid library chunk" }, 400);
        }
        const payload = await request.text();
        if (!payload || Buffer.byteLength(payload) > 1_400_000) return json({ error: "Library chunk is too large" }, 413);
        if (index === 0) {
          await sql`delete from ibramusic_private.library_upload_chunks where owner_id = ${owner}
            and created_at < now() - interval '1 hour'`;
        }
        await sql`
          insert into ibramusic_private.library_upload_chunks (owner_id, upload_id, chunk_index, payload)
          values (${owner}, ${uploadId}, ${index}, ${payload})
          on conflict (owner_id, upload_id, chunk_index) do update set payload = excluded.payload
        `;
        return new Response(null, { status: 204, headers });
      }

      const body = await request.json().catch(() => null) as { chunks?: unknown; exists?: unknown; updated_at?: unknown } | null;
      if (!body || typeof body.chunks !== "number" || !Number.isInteger(body.chunks) || body.chunks < 1 || body.chunks > 64 ||
          typeof body.exists !== "boolean" ||
          (body.updated_at !== null && (typeof body.updated_at !== "string" || !Number.isFinite(Date.parse(body.updated_at))))) {
        return json({ error: "Invalid library request" }, 400);
      }
      const staged = sql`
        select string_agg(payload, '' order by chunk_index)::jsonb as data
        from ibramusic_private.library_upload_chunks
        where owner_id = ${owner} and upload_id = ${uploadId}
        having count(*) = ${body.chunks} and min(chunk_index) = 0
          and max(chunk_index) = ${body.chunks - 1} and sum(octet_length(payload)) <= 16777216
      `;
      const save = body.exists
        ? sql`with uploaded as (${staged})
            update supabase_import.user_sync as library set data = case
              when library.data ? 'listeningArchive' and not (uploaded.data ? 'listeningArchive')
                then jsonb_set(uploaded.data, '{listeningArchive}', library.data -> 'listeningArchive')
              else uploaded.data
            end,
              updated_at = greatest(clock_timestamp(), updated_at + interval '1 microsecond')
            from uploaded where id = ${owner} and jsonb_typeof(uploaded.data) = 'object'
              and updated_at is not distinct from ${body.updated_at}::timestamptz returning id`
        : sql`with uploaded as (${staged})
            insert into supabase_import.user_sync (id, data)
            select ${owner}, data from uploaded where jsonb_typeof(data) = 'object'
            on conflict (id) do nothing returning id`;
      const [result] = await sql.transaction([save, sql`
        delete from ibramusic_private.library_upload_chunks where owner_id = ${owner} and upload_id = ${uploadId}
      `]);
      return result.length ? json({ saved: true }) : json({ error: "Library changed during upload" }, 409);
    } catch (error) {
      if ((error as { code?: string })?.code === "22P02") return json({ error: "Invalid library data" }, 400);
      return json({ error: "Library sync is unavailable" }, 503);
    }
  }

  return { featured, library, shares: createSharesHandler(sql, getSubject) };
}

export function vercelNeonHandler(route: keyof ReturnType<typeof createNeonHandlers>) {
  let handlers: ReturnType<typeof createNeonHandlers> | undefined;
  return (request: Request) => {
    if (process.env.VERCEL_ENV !== "preview" || !process.env.NEON_AUTH_BASE_URL || !process.env.DATABASE_URL_UNPOOLED) {
      return json({ error: "Neon preview is unavailable" }, 503);
    }
    handlers ??= createNeonHandlers(process.env.NEON_AUTH_BASE_URL, process.env.DATABASE_URL_UNPOOLED);
    return handlers[route](request);
  };
}
