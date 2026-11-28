import http from "node:http";
import { URL } from "node:url";
import { createApp } from "./app.js";
import { OAuthClient } from "./auth/oauth.js";
import { parseWhen } from "./config.js";
import { parseIntent } from "./core/query.js";
import { getProvider } from "./core/providers.js";
import type { TransportKind } from "./types.js";

const app = createApp();

function send(res: http.ServerResponse, status: number, payload: unknown) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  });
  res.end(body);
}

function authorized(req: http.IncomingMessage): boolean {
  const token = app.config.http.token;
  if (!token) return true;
  const header = req.headers.authorization ?? "";
  return header === `Bearer ${token}`;
}

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    send(res, 204, {});
    return;
  }
  if (!authorized(req)) {
    send(res, 401, { ok: false, error: "Unauthorized" });
    return;
  }

  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const q = url.searchParams;

  try {
    if (req.method === "GET" && url.pathname === "/health") {
      const status = await app.oauth.status();
      send(res, 200, {
        ok: true,
        transport: app.transport.kind,
        signedIn: status.signedIn,
        account: status.account,
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/auth/status") {
      send(res, 200, { ok: true, ...(await app.oauth.status()) });
      return;
    }

    if (req.method === "POST" && url.pathname === "/auth/login") {
      const body = await readBody(req);
      const kind = ((body.transport as TransportKind) ?? q.get("transport") ?? app.config.transport) as TransportKind;
      const oauth = new OAuthClient(app.config, kind);

      // Browser + PKCE flow: we hand back a URL immediately and keep the
      // listener running until the browser redirects back with the code.
      let resolveUrl!: (url: string) => void;
      const urlReady = new Promise<string>((resolve) => {
        resolveUrl = resolve;
      });
      const login = oauth.loginBrowser({ onUrl: (url) => resolveUrl(url) });
      login.catch(() => undefined);

      const authUrl = await urlReady;
      send(res, 200, {
        ok: true,
        transport: kind,
        verificationUri: authUrl,
        message: "Open this URL in a browser to sign in. The token is saved automatically.",
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/messages") {
      const messages = await app.service.listMessages({
        limit: q.get("limit") ? Number(q.get("limit")) : undefined,
        scan: q.get("scan") ? Number(q.get("scan")) : undefined,
        from: q.get("from") ?? undefined,
        subject: q.get("subject") ?? undefined,
        body: q.get("q") ?? undefined,
        since: parseWhen(q.get("since") ?? undefined),
        until: parseWhen(q.get("until") ?? undefined),
        unreadOnly: q.get("unread") === "true" || q.get("unread") === "1",
        folder: q.get("folder") ?? undefined,
      });
      send(res, 200, { ok: true, count: messages.length, messages });
      return;
    }

    if (req.method === "GET" && url.pathname === "/code") {
      const providerKey = q.get("provider") ?? undefined;
      const provider = providerKey ? getProvider(providerKey) : undefined;
      if (providerKey && !provider) {
        send(res, 400, { ok: false, error: `Unknown provider "${providerKey}"` });
        return;
      }
      const result = await app.service.findVerificationCode({
        provider,
        body: q.get("q") ?? undefined,
        from: q.get("from") ?? undefined,
        subject: q.get("subject") ?? undefined,
        since: parseWhen(q.get("since") ?? undefined),
        until: parseWhen(q.get("until") ?? undefined),
        scan: q.get("scan") ? Number(q.get("scan")) : undefined,
        limit: q.get("limit") ? Number(q.get("limit")) : undefined,
      });
      if (!result) {
        send(res, 404, { ok: false, found: false });
        return;
      }
      send(res, 200, {
        ok: true,
        found: true,
        code: result.code,
        confidence: Number(result.confidence.toFixed(2)),
        provider: result.provider,
        message: {
          from: result.message.from,
          subject: result.message.subject,
          date: result.message.date,
        },
        candidates: result.candidates,
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/search") {
      const body = await readBody(req);
      const query = String(body.query ?? q.get("query") ?? "").trim();
      if (!query) {
        send(res, 400, { ok: false, error: "Missing query" });
        return;
      }
      const intent = parseIntent(query);
      const result = await app.service.search(intent);
      if (result.mode === "code") {
        send(res, result.code ? 200 : 404, {
          ok: Boolean(result.code),
          found: Boolean(result.code),
          query,
          code: result.code?.code,
          confidence: result.code ? Number(result.code.confidence.toFixed(2)) : undefined,
          provider: result.code?.provider,
          message: result.code
            ? {
                from: result.code.message.from,
                subject: result.code.message.subject,
                date: result.code.message.date,
              }
            : undefined,
          candidates: result.code?.candidates,
        });
        return;
      }
      send(res, 200, { ok: true, query, messages: result.messages });
      return;
    }

    send(res, 404, { ok: false, error: `No route for ${req.method} ${url.pathname}` });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    send(res, 500, { ok: false, error: message });
  }
});

server.listen(app.config.http.port, app.config.http.host, () => {
  process.stderr.write(
    `try-email-api HTTP server on http://${app.config.http.host}:${app.config.http.port} (transport: ${app.transport.kind})\n`,
  );
});
