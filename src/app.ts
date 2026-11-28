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
      if (!autoLogin) {
        throw new AuthNeededError(
          "Not signed in. Run `npm run auth` (or POST /auth/login for the HTTP API) first.",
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
