import { loadConfig, type AppConfig } from "./config.js";
import fs from "node:fs";
import {
  AuthNeededError,
  OAuthClient,
  type OAuthMode,
} from "./auth/oauth.js";
import { MailService } from "./core/service.js";
import { ImapTransport } from "./transports/imap.js";
import { GraphTransport } from "./transports/graph.js";
import type { MailTransport, TransportKind } from "./types.js";
import type { DevicePrompt } from "./auth/oauth.js";

export type { DevicePrompt };

export interface App {
  config: AppConfig;
  service: MailService;
  transport: MailTransport;
  oauth: OAuthClient;
}

export function createApp(
  options: {
    transport?: TransportKind;
    onPrompt?: (info: DevicePrompt) => void;
    /** When true, a missing token triggers an interactive browser sign-in. */
    autoLogin?: boolean;
  } = {},
): App {
  const config = loadConfig();
  const transportKind = options.transport ?? config.transport;
  const oauth = new OAuthClient(config, transportKind as OAuthMode);
  const autoLogin = options.autoLogin ?? false;

  /**
   * An interactive browser sign-in only makes sense when there is a human at
   * a terminal. In CI, cron jobs, MCP servers or headless servers there is
   * nobody to click the link — so we fail fast with a clear message instead
   * of hanging for 15 minutes.
   *
   * The permanent credential (`MAIL_REFRESH_TOKEN`) is the headless path.
   */
  const interactive =
    process.env.MAIL_ALLOW_INTERACTIVE_LOGIN === "true" ||
    (Boolean(process.stdin.isTTY) && process.env.CI !== "true");

  const onPrompt =
    options.onPrompt ??
    ((info: DevicePrompt) => {
      process.stderr.write(`\n${info.message}\n\n`);
    });

  const getToken = async () => {
    try {
      return await oauth.getToken();
    } catch (err) {
      if (!(err instanceof AuthNeededError)) throw err;
      if (!autoLogin || !interactive) {
        throw new AuthNeededError(
          "Not signed in. Set MAIL_REFRESH_TOKEN in .env (permanent credential), or run `npm run setup` once.",
          interactive
            ? "Run `npm run auth` and complete the browser sign-in."
            : "No interactive terminal detected, so the browser sign-in was skipped.",
        );
      }
      const tokens = await oauth.loginBrowser({
        onUrl: (url) => {
          process.stdout.write(`${url}\n`);
          try {
            fs.mkdirSync(".cache", { recursive: true });
            fs.writeFileSync(".cache/auth-url.txt", url, "utf8");
          } catch {
            // ignore
          }
        },
      });
      return tokens.accessToken;
    }
  };

  const getAccount = async () => {
    const status = await oauth.status();
    return status.account;
  };

  const transport: MailTransport =
    transportKind === "graph"
      ? new GraphTransport(config, getToken)
      : new ImapTransport(config, getToken, getAccount);

  return { config, service: new MailService(transport), transport, oauth };
}
