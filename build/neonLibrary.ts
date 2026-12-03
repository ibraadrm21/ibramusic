import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import { createNeonHandlers } from "../server/neon";

export function neonLibrary(authUrl: string, databaseUrl: string): Plugin {
  const handlers = createNeonHandlers(authUrl, databaseUrl);

  async function handle(
    route: keyof typeof handlers,
    request: IncomingMessage,
    response: ServerResponse,
  ) {
    try {
      const headers = new Headers();
      if (request.headers.authorization) headers.set("Authorization", request.headers.authorization);
      const hasBody = request.method === "PUT" || request.method === "POST";
      const input = new Request(new URL(request.url ?? "/", "http://localhost"), {
        method: request.method,
        headers,
        ...(hasBody ? { body: Readable.toWeb(request), duplex: "half" } : {}),
      } as RequestInit);
      const output = await handlers[route](input);
      response.writeHead(output.status, Object.fromEntries(output.headers));
      response.end(Buffer.from(await output.arrayBuffer()));
    } catch {
      response.writeHead(503, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      response.end(JSON.stringify({ error: "Neon is unavailable" }));
    }
  }

  return {
    name: "ibramusic-neon-library",
    configureServer(server) {
      server.middlewares.use("/api/neon-featured", (request, response) => void handle("featured", request, response));
      server.middlewares.use("/api/neon-library", (request, response) => void handle("library", request, response));
      server.middlewares.use("/api/neon-shares", (request, response) => void handle("shares", request, response));
    },
  };
}
