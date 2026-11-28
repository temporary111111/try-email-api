#!/usr/bin/env node
import { parseArgs } from "node:util";
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createInterface } from "node:readline/promises";
import { createApp } from "./app.js";
import { AuthError, OAuthClient } from "./auth/oauth.js";
import { loadConfig, parseWhen } from "./config.js";
import { parseIntent } from "./core/query.js";
import { PROVIDERS, getProvider } from "./core/providers.js";
import type { TransportKind } from "./types.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    limit: { type: "string" },
    scan: { type: "string" },
    from: { type: "string" },
    subject: { type: "string" },
    q: { type: "string" },
    since: { type: "string" },
    until: { type: "string" },
    provider: { type: "string" },
    transport: { type: "string" },
    folder: { type: "string" },
    pretty: { type: "boolean", default: false },
    unread: { type: "boolean", default: false },
    bodies: { type: "string" },
    open: { type: "boolean", default: false },
    env: { type: "boolean", default: false },
    token: { type: "string" },
    "token-file": { type: "string" },
    check: { type: "boolean", default: false },
  },
});

const command = positionals[0] ?? "help";
const transportArg = values.transport as string | undefined;
const transport = transportArg === "imap" || transportArg === "graph" ? transportArg : undefined;

function print(value: unknown, pretty = values.pretty) {
  process.stdout.write(`${JSON.stringify(value, null, pretty ? 2 : 0)}\n`);
}

function printHelp() {
  process.stdout.write(
    [
      "try-email-api — Outlook mail retrieval + verification-code extraction",
      "",
      "Usage: tsx src/cli.ts <command> [options]",
      "",
      "Commands:",
      "  setup                Prepare this machine (.env + credential) — for a new device",
      "  auth                 Sign in (OAuth2 browser + PKCE). Use --transport graph|imap|both",
      "  token                Print the permanent refresh token (paste into .env)",
      "  messages             List latest messages",
      "  code                 Find the latest verification code",
      "  search <query>       Natural-language request, e.g. \"latest chatgpt verification code\"",
      "  providers            List known provider profiles",
      "  serve                Start the local HTTP API",
      "  mcp                  Start the MCP (stdio) server",
      "",
      "Options:",
      "  --limit <n>          How many results to return",
      "  --scan <n>           How many recent messages to scan",
      "  --from <text>        Sender filter",
      "  --subject <text>     Subject filter",
      "  --q <text>           Free-text filter (subject/body/sender)",
      "  --since <when>       ISO date or duration (e.g. 2h, 7d)",
      "  --until <when>       ISO date or duration",
      "  --provider <key>     Provider profile (chatgpt, google, microsoft, ...)",
      "  --transport <kind>   imap | graph",
      "  --folder <name>      IMAP folder (default INBOX)",
      "  --unread             Only unread messages",
      "  --pretty             Pretty-print JSON",
      "  --open               Open the auth URL in the default browser",
      "  --env                (token command) print only the .env line",
      "  --token <value>      (setup command) the refresh token, non-interactive",
      "  --token-file <path>  (setup command) read the refresh token from a file",
      "  --check              (setup command) validate the current setup only",
      "",
    ].join("\n"),
  );
}

async function main() {
  switch (command) {
    case "auth": {
      const app = createApp({ transport });
      const kinds: TransportKind[] =
        transportArg === "both" ? ["imap", "graph"] : [transport ?? app.config.transport];
      const results = [];
      for (const kind of kinds) {
        const oauth = new OAuthClient(app.config, kind);
        const tokens = await oauth.loginBrowser({
          onUrl: (url) => {
            // Written to stdout + a file so it can be copied reliably (long URLs).
            process.stdout.write(`${url}\n`);
            try {
              fs.mkdirSync(".cache", { recursive: true });
              fs.writeFileSync(".cache/auth-url.txt", url, "utf8");
            } catch {
              // ignore
            }
            if (values.open) openInBrowser(url);
          },
        });
        results.push({
          transport: kind,
          account: tokens.account,
          clientId: tokens.clientId,
          publicClient: oauth.usesPublicClient,
          expiresAt: new Date(tokens.expiresAt).toISOString(),
        });
      }
      print({ ok: true, signedIn: results });
      break;
    }

    case "setup": {
      await runSetup(values.token, values["token-file"], values.check);
      break;
    }

    case "token": {
      // Prints the long-lived refresh token — the "one permanent string" that
      // can be pasted into .env as MAIL_REFRESH_TOKEN.
      const app = createApp({ transport });
      const kinds: TransportKind[] =
        transportArg === "both" ? ["imap", "graph"] : [transport ?? app.config.transport];
      const credentials = [];
      for (const kind of kinds) {
        const oauth = new OAuthClient(app.config, kind);
        credentials.push(await oauth.exportCredential());
      }

      if (values.env) {
        for (const c of credentials) {
          process.stdout.write(`MAIL_REFRESH_TOKEN=${c.refreshToken}\n`);
        }
        break;
      }

      print({
        ok: true,
        credentials,
        envSnippet: credentials
          .map((c) => `# ${c.mode} (${c.account ?? "unknown account"})\nMAIL_REFRESH_TOKEN=${c.refreshToken}`)
          .join("\n"),
        note:
          "Paste the refresh token into .env as MAIL_REFRESH_TOKEN. It stays valid until you revoke the app or 90 days pass without use.",
      });
      break;
    }

    case "messages": {
      const app = createApp({ transport, autoLogin: true });
      const messages = await app.service.listMessages({
        limit: values.limit ? Number(values.limit) : undefined,
        scan: values.scan ? Number(values.scan) : undefined,
        from: values.from,
        subject: values.subject,
        body: values.q,
        since: parseWhen(values.since),
        until: parseWhen(values.until),
        unreadOnly: values.unread,
        folder: values.folder,
      });
      print({ ok: true, count: messages.length, messages });
      break;
    }

    case "code": {
      const app = createApp({ transport, autoLogin: true });
      const provider = values.provider ? getProvider(values.provider) : undefined;
      if (values.provider && !provider) {
        process.stderr.write(
          `Unknown provider "${values.provider}". Known: ${PROVIDERS.map((p) => p.key).join(", ")}\n`,
        );
        process.exitCode = 2;
        return;
      }
      const result = await app.service.findVerificationCode({
        provider,
        body: values.q,
        from: values.from,
        subject: values.subject,
        since: parseWhen(values.since),
        until: parseWhen(values.until),
        scan: values.scan ? Number(values.scan) : undefined,
        limit: values.limit ? Number(values.limit) : undefined,
        maxBodies: values.bodies ? Number(values.bodies) : undefined,
        unreadOnly: values.unread,
      });
      if (!result) {
        print({ ok: false, found: false, message: "No verification code found." });
        process.exitCode = 2;
        return;
      }
      print({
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
        scanned: result.scanned,
        matched: result.matched,
      });
      break;
    }

    case "search": {
      const query = positionals.slice(1).join(" ").trim();
      if (!query) {
        process.stderr.write('Usage: tsx src/cli.ts search "latest chatgpt verification code"\n');
        process.exitCode = 2;
        return;
      }
      const app = createApp({ transport, autoLogin: true });
      const intent = parseIntent(query);
      const result = await app.service.search(intent);
      if (result.mode === "code") {
        if (!result.code) {
          print({ ok: false, found: false, query, intent: summarize(intent) });
          process.exitCode = 2;
          return;
        }
        print({
          ok: true,
          found: true,
          query,
          code: result.code.code,
          confidence: Number(result.code.confidence.toFixed(2)),
          provider: result.code.provider,
          message: {
            from: result.code.message.from,
            subject: result.code.message.subject,
            date: result.code.message.date,
          },
          candidates: result.code.candidates,
        });
      } else {
        print({ ok: true, query, intent: summarize(intent), messages: result.messages });
      }
      break;
    }

    case "providers": {
      print(PROVIDERS.map((p) => ({ key: p.key, name: p.name, keywords: p.keywords })));
      break;
    }

    case "serve": {
      await import("./http.js");
      break;
    }

    case "mcp": {
      await import("./mcp.js");
      break;
    }

    case "help":
    default:
      printHelp();
      break;
  }
}

/**
 * New-device / fresh-clone setup.
 *
 * Creates `.env` from `.env.example`, asks for the permanent credential
 * (the refresh token), validates it against Microsoft Graph, and saves it.
 *
 *   npm run setup                    # interactive (recommended)
 *   npm run setup -- --token-file token.txt   # non-interactive, shell-safe
 *   npm run setup -- --check         # validate what is already configured
 */
async function runSetup(
  tokenArg: string | undefined,
  tokenFile: string | undefined,
  checkOnly: boolean,
): Promise<void> {
  const steps: string[] = [];

  // --- 0. sanity: Node version -------------------------------------------
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  if (nodeMajor < 20) {
    throw new Error(`Node 20+ is required (found ${process.versions.node}).`);
  }
  steps.push(`Node ${process.versions.node} ✓`);

  // --- 1. .env file ------------------------------------------------------
  const envPath = ".env";
  if (!fs.existsSync(envPath)) {
    if (!fs.existsSync(".env.example")) {
      throw new Error(".env.example not found — are you in the project folder?");
    }
    fs.copyFileSync(".env.example", envPath);
    steps.push("Created .env from .env.example ✓");
  } else {
    steps.push(".env already exists ✓");
  }

  // --- 2. the credential -------------------------------------------------
  let token = tokenArg?.trim();
  if (!token && tokenFile) {
    // Preferred for automation: the token contains characters (!, *, $) that
    // shells mangle when passed as a command-line argument.
    token = fs.readFileSync(tokenFile, "utf8").trim();
  }
  if (!checkOnly) {
    if (!token) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      process.stderr.write(
        "\nPaste the permanent credential (MAIL_REFRESH_TOKEN).\n" +
          "Get it on your old device with:  npm run token -- --env\n" +
          "If you don't have it yet, run:    npm run auth   (one-time browser sign-in)\n\n",
      );
      token = (await rl.question("MAIL_REFRESH_TOKEN: ")).trim();
      rl.close();
    }
  }

  if (token) {
    // Validate against Graph before saving — fail fast, no half-broken setup.
    process.env.MAIL_REFRESH_TOKEN = token;
    const cfg = loadConfig();
    const oauth = new OAuthClient(cfg, cfg.transport);
    try {
      const accessToken = await oauth.getTokenFromEnv();
      const who = await fetch(
        "https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName",
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      let account: string | undefined;
      if (who.ok) {
        const data = (await who.json()) as { mail?: string; userPrincipalName?: string };
        account = data.mail ?? data.userPrincipalName;
      }
      steps.push(`Credential validated ✓${account ? ` (${account})` : ""}`);
    } catch (err) {
      throw new Error(
        `The credential was rejected by Microsoft: ${err instanceof Error ? err.message : String(err)}\n` +
          "Nothing was written to .env.",
      );
    }
    writeEnvToken(token);
    steps.push("Saved MAIL_REFRESH_TOKEN to .env ✓");
  }

  // --- 3. verify the whole thing -----------------------------------------
  const cfg = loadConfig();
  const oauth = new OAuthClient(cfg, cfg.transport);
  const status = await oauth.status();
  steps.push(
    status.signedIn
      ? `Signed in ✓ (${status.account ?? "unknown account"}, source: ${status.source ?? "cache"})`
      : "NOT signed in — no valid credential found.",
  );

  print({ ok: status.signedIn, steps, next: "npm run search -- \"latest chatgpt verification code\"" });
}

/** Insert or replace MAIL_REFRESH_TOKEN in .env (no BOM, UTF-8). */
function writeEnvToken(token: string): void {
  const envPath = ".env";
  let text = fs.readFileSync(envPath, "utf8").replace(/^\uFEFF/, "");
  const line = `MAIL_REFRESH_TOKEN=${token}`;
  if (/^MAIL_REFRESH_TOKEN=.*$/m.test(text)) {
    text = text.replace(/^MAIL_REFRESH_TOKEN=.*$/m, line);
  } else {
    if (!text.endsWith("\n")) text += "\n";
    text += `\n# --- Permanent credential (issued by \`npm run token -- --env\`) ---\n${line}\n`;
  }
  fs.writeFileSync(envPath, text, { encoding: "utf8" });
}

function summarize(intent: ReturnType<typeof parseIntent>) {
  return {
    mode: intent.mode,
    provider: intent.provider?.key,
    since: intent.since?.toISOString(),
    until: intent.until?.toISOString(),
    limit: intent.limit,
    keywords: intent.keywords,
  };
}

/** Open a URL in the user's default browser. The URL must stay quoted: it contains "&". */
function openInBrowser(url: string): void {
  const platform = process.platform;
  const command =
    platform === "win32"
      ? { file: "cmd", args: ["/c", "start", "", `"${url}"`] }
      : platform === "darwin"
        ? { file: "open", args: [url] }
        : { file: "xdg-open", args: [url] };
  try {
    const child = spawn(command.file, command.args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
  } catch {
    // Non-fatal: the URL is printed to stdout as well.
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  const hint = err instanceof AuthError ? err.hint : undefined;
  const cause = err instanceof Error && err.cause ? String(err.cause) : undefined;
  process.stderr.write(`${JSON.stringify({ ok: false, error: message, hint, cause })}\n`);
  process.exitCode = 1;
});
