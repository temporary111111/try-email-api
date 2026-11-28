import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import type { TransportKind } from "./types.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const projectRoot = path.resolve(here, "..");

// Load .env once, at import time. Search the project root first, then the
// current working directory (so the tool also works when installed elsewhere).
dotenv.config({
  path: [path.join(projectRoot, ".env"), path.resolve(process.cwd(), ".env")],
  quiet: true,
});

export interface AppConfig {
  /** Azure AD / Entra application (client) id. Optional — a public client id is used when empty. */
  clientId: string;
  /** Optional client secret (only for your own confidential app registration). */
  clientSecret?: string;
  /** Directory (tenant) id or "common"/"consumers". */
  tenant: string;
  authority: string;
  transport: TransportKind;
  imap: { host: string; port: number; secure: boolean };
  graphBaseUrl: string;
  /** Where OAuth tokens are persisted. */
  cacheFile: string;
  /**
   * A long-lived OAuth refresh token supplied via the environment
   * (`MAIL_REFRESH_TOKEN`). This is the "one permanent string" credential:
   * it never expires on its own as long as it is used at least once every
   * 90 days, and the tool exchanges it for short-lived access tokens
   * automatically.
   */
  refreshToken?: string;
  /** Optional account hint (email) used for IMAP login. */
  accountHint?: string;
  http: { host: string; port: number; token?: string };
  logLevel: "silent" | "error" | "info" | "verbose";
}

export function scopesFor(transport: TransportKind): string[] {
  if (transport === "graph") {
    return ["https://graph.microsoft.com/Mail.Read", "offline_access"];
  }
  return [
    "https://outlook.office365.com/IMAP.AccessAsUser.All",
    "offline_access",
  ];
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const transport = (env.MAIL_TRANSPORT ?? "graph").toLowerCase() as TransportKind;
  if (transport !== "imap" && transport !== "graph") {
    throw new Error(`Invalid MAIL_TRANSPORT "${transport}" (expected "imap" or "graph")`);
  }

  const tenant = env.MSAL_TENANT ?? "common";
  const cacheDir = env.MAIL_CACHE_DIR ?? path.join(projectRoot, ".cache");
  fs.mkdirSync(cacheDir, { recursive: true });

  return {
    clientId: env.MSAL_CLIENT_ID ?? "",
    clientSecret: env.MSAL_CLIENT_SECRET || undefined,
    tenant,
    authority: `https://login.microsoftonline.com/${tenant}`,
    transport,
    imap: {
      host: env.IMAP_HOST ?? "outlook.office365.com",
      port: Number(env.IMAP_PORT ?? 993),
      secure: (env.IMAP_SECURE ?? "true").toLowerCase() !== "false",
    },
    graphBaseUrl: env.GRAPH_BASE_URL ?? "https://graph.microsoft.com/v1.0",
    cacheFile: env.MAIL_TOKEN_CACHE ?? path.join(cacheDir, "tokens.json"),
    refreshToken: env.MAIL_REFRESH_TOKEN || undefined,
    accountHint: env.MAIL_USERNAME || undefined,
    http: {
      host: env.HTTP_HOST ?? "127.0.0.1",
      port: Number(env.HTTP_PORT ?? 8790),
      token: env.API_TOKEN || undefined,
    },
    logLevel: (env.LOG_LEVEL ?? "error") as AppConfig["logLevel"],
  };
}

/** Parse a flexible date/duration value ("2h", "30m", "7d", or an ISO date). */
export function parseWhen(value: string | undefined | Date): Date | undefined {
  if (value === undefined) return undefined;
  if (value instanceof Date) return value;
  const raw = value.trim();
  const rel = /^(\d+)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)$/i.exec(raw);
  if (rel) {
    const amount = Number(rel[1]);
    const unit = rel[2]!.toLowerCase();
    const ms =
      unit.startsWith("m") && !unit.startsWith("mo")
        ? amount * 60_000
        : unit.startsWith("h")
          ? amount * 3_600_000
          : amount * 86_400_000;
    return new Date(Date.now() - ms);
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Cannot parse date/duration: "${raw}"`);
  }
  return parsed;
}
