import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { EventEmitter } from "node:events";
import { createHash, randomBytes } from "node:crypto";
import type { AppConfig } from "../config.js";

/**
 * Mozilla Thunderbird's public client id (a third-party app, not a Microsoft
 * first-party app).
 *
 * Why not Microsoft's own public clients (e.g. Azure CLI)? Because Microsoft
 * blocks *first-party* applications from obtaining user consent for scopes they
 * are not pre-authorized for:
 *   "The application is a first party application, the user does not have consent,
 *    and users are not permitted to consent to first party applications."
 * That makes them unusable for Graph `Mail.Read` on personal Microsoft accounts.
 *
 * Thunderbird's client id is a widely used public client id (mutt-wizard,
 * oauth2ms, isync, Thunderbird itself) and it works with personal @outlook.com
 * accounts. Set MSAL_CLIENT_ID in .env to use your own app registration instead.
 */
export const PUBLIC_CLIENT_ID = "9e5f94bc-e8a4-4e73-b8be-63364c29d753";

const IMAP_RESOURCE = "https://outlook.office365.com/";
const GRAPH_SCOPE = "https://graph.microsoft.com/Mail.Read";

export type OAuthMode = "imap" | "graph";

export class AuthError extends Error {
  constructor(
    message: string,
    readonly hint?: string,
  ) {
    super(message);
    this.name = "AuthError";
  }
}export class AuthNeededError extends AuthError {
  constructor(message = "Not signed in. Run the auth command first.", hint?: string) {
    super(message, hint ?? "Run `npm run auth` and complete the browser sign-in.");
    this.name = "AuthNeededError";
  }
}

export interface TokenSet {
  accessToken: string;
  refreshToken?: string;
  /** Epoch ms. */
  expiresAt: number;
  account?: string;
  clientId: string;
  mode: OAuthMode;
}

interface DeviceCodeResponse {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete?: string;
  expires_in: number;
  interval: number;
  message: string;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  id_token?: string;
  error?: string;
  error_description?: string;
}

export interface DevicePrompt {
  userCode: string;
  verificationUri: string;
  message: string;
}

function decodeJwtPayload(token: string | undefined): Record<string, unknown> | undefined {
  if (!token) return undefined;
  const parts = token.split(".");
  if (parts.length < 2) return undefined;
  try {
    const json = Buffer.from(parts[1]!, "base64url").toString("utf8");
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function accountFromIdToken(idToken: string | undefined): string | undefined {
  const claims = decodeJwtPayload(idToken);
  if (!claims) return undefined;
  for (const key of ["preferred_username", "email", "upn", "unique_name"]) {
    const value = claims[key];
    if (typeof value === "string" && value.includes("@")) return value;
  }
  return undefined;
}

/**
 * Self-contained OAuth2 device-code flow with disk-cached tokens.
 *
 * - IMAP mode uses the v1 endpoint with a `resource` (classic Exchange Online IMAP OAuth).
 * - Graph mode uses the v2 endpoint with delegated scopes.
 *
 * Works with any public client id, including Microsoft's own public client
 * (no app registration required) and your own app registration.
 */
export class OAuthClient {
  private readonly clientId: string;
  private readonly tenant: string;
  private readonly mode: OAuthMode;
  private readonly cacheFile: string;
  private readonly clientSecret?: string;
  /** Long-lived refresh token supplied through the environment. */
  private readonly envRefreshToken?: string;

  constructor(cfg: AppConfig, mode: OAuthMode) {
    this.configuredClientId = cfg.clientId ?? "";
    this.clientId = this.configuredClientId || PUBLIC_CLIENT_ID;
    this.tenant = cfg.tenant;
    this.mode = mode;
    this.cacheFile = cfg.cacheFile;
    this.clientSecret = cfg.clientSecret;
    this.envRefreshToken = cfg.refreshToken;
  }

  get usesPublicClient(): boolean {
    return !this.configuredClientId;
  }

  private readonly configuredClientId: string;

  private get base(): string {
    return `https://login.microsoftonline.com/${this.tenant}`;
  }

  private get deviceCodeUrl(): string {
    return this.mode === "graph"
      ? `${this.base}/oauth2/v2.0/devicecode`
      : `${this.base}/oauth2/devicecode`;
  }

  private get tokenUrl(): string {
    return this.mode === "graph"
      ? `${this.base}/oauth2/v2.0/token`
      : `${this.base}/oauth2/token`;
  }

  private get scopes(): string {
    return this.mode === "graph"
      ? `${GRAPH_SCOPE} offline_access openid profile`
      : // v1 (resource-based) scope names for Exchange Online IMAP.
        "IMAP.AccessAsUser.All openid profile offline_access";
  }

  private cacheKey(): string {
    return `${this.mode}:${this.clientId}`;
  }

  private readCache(): Record<string, TokenSet> {
    try {
      const raw = fs.readFileSync(this.cacheFile, "utf8").replace(/^\uFEFF/, "");
      return JSON.parse(raw) as Record<string, TokenSet>;
    } catch {
      return {};
    }
  }

  private writeCache(tokens: TokenSet): void {
    const cache = this.readCache();
    cache[this.cacheKey()] = tokens;
    fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true });
    fs.writeFileSync(this.cacheFile, JSON.stringify(cache, null, 2), { encoding: "utf8", mode: 0o600 });
  }

  /**
   * Cached token, refreshed automatically when expired.
   *
   * Resolution order:
   *   1. the on-disk token cache (`.cache/tokens.json`)
   *   2. `MAIL_REFRESH_TOKEN` from the environment — the "permanent" credential
   *   3. otherwise: not signed in
   */
  async getToken(): Promise<string> {
    const cached = this.readCache()[this.cacheKey()];
    if (cached) {
      if (cached.expiresAt - Date.now() > 60_000) {
        return cached.accessToken;
      }

      if (cached.refreshToken) {
        try {
          const refreshed = await this.refresh(cached.refreshToken);
          return refreshed.accessToken;
        } catch (err) {
          // Fall through: the env refresh token may still be usable.
          if (!this.envRefreshToken) {
            throw new AuthNeededError(
              `Token refresh failed: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
      }
    }

    if (this.envRefreshToken) {
      try {
        const refreshed = await this.refresh(this.envRefreshToken);
        return refreshed.accessToken;
      } catch (err) {
        throw new AuthNeededError(
          `MAIL_REFRESH_TOKEN was rejected: ${err instanceof Error ? err.message : String(err)}`,
          "Run `npm run auth` again, then copy the fresh refresh token into .env (npm run token -- --env).",
        );
      }
    }

    throw new AuthNeededError();
  }

  /**
   * Exchange the environment-provided refresh token for an access token,
   * ignoring the on-disk cache. Used to validate a credential before saving it.
   */
  async getTokenFromEnv(): Promise<string> {
    if (!this.envRefreshToken) {
      throw new AuthNeededError(
        "No MAIL_REFRESH_TOKEN found in the environment.",
        "Run `npm run auth` first, then `npm run token -- --env`.",
      );
    }
    const refreshed = await this.refresh(this.envRefreshToken);
    return refreshed.accessToken;
  }

  /**
   * The long-lived credential, suitable for storing in `.env` / a secret store.
   *
   * Returns the refresh token bound to this account + client id. It stays
   * valid until Microsoft revokes it (password change, "sign out everywhere",
   * or revoking the app in account.microsoft.com) or until it has been unused
   * for 90 days.
   */
  async exportCredential(): Promise<{
    account?: string;
    clientId: string;
    mode: OAuthMode;
    tenant: string;
    refreshToken: string;
  }> {
    const cached = this.readCache()[this.cacheKey()];
    let refreshToken = cached?.refreshToken ?? this.envRefreshToken;
    if (!refreshToken) {
      throw new AuthNeededError(
        "No refresh token available yet. Run `npm run auth` first.",
      );
    }

    let account = cached?.account;
    try {
      // Redeeming rotates the token; hand back the newest one.
      const refreshed = await this.refresh(refreshToken);
      refreshToken = refreshed.refreshToken ?? refreshToken;
      account = refreshed.account ?? account;
    } catch {
      // Keep the cached value — the caller just wants the string.
    }

    return {
      account,
      clientId: this.clientId,
      mode: this.mode,
      tenant: this.tenant,
      refreshToken,
    };
  }

  /**
   * OAuth2 Authorization Code + PKCE against a local redirect listener.
   *
   * UX: we print a URL, the user opens it in their own browser, signs in, and
   * Microsoft redirects back to http://localhost:<port> where we capture the
   * code automatically. No device code to type, no secrets needed.
   */
  async loginBrowser(
    options: { port?: number; timeoutMs?: number; onUrl?: (url: string) => void } = {},
  ): Promise<TokenSet> {
    const port = options.port ?? 0;
    const verifier = b64url(randomBytes(32));
    const challenge = b64url(createHash("sha256").update(verifier).digest());
    const state = b64url(randomBytes(16));

    const { emitter, httpServer, redirectUri } = await startLocalServer(port, state);
    const authUrl = this.authorizeUrl(redirectUri, challenge, state);

    options.onUrl?.(authUrl);

    const code = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new AuthError("Timed out waiting for the browser sign-in."));
      }, options.timeoutMs ?? 15 * 60_000);

      emitter.on("authorization", (authCode: string) => {
        clearTimeout(timer);
        resolve(authCode);
      });
      emitter.on("error", (err: Error) => {
        clearTimeout(timer);
        reject(err);
      });
    }).finally(() => {
      httpServer.close();
    });

    const tokens = await this.exchangeCode(code, redirectUri, verifier);
    this.writeCache(tokens);
    return { ...tokens, account: tokens.account ?? (await this.discoverAccount(tokens.accessToken)) };
  }

  /** Exchange an authorization code for tokens. */
  private async exchangeCode(
    code: string,
    redirectUri: string,
    verifier: string,
  ): Promise<TokenSet> {
    const body = new URLSearchParams({
      client_id: this.clientId,
      code,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
      code_verifier: verifier,
    });
    if (this.clientSecret) body.set("client_secret", this.clientSecret);
    if (this.mode === "graph") body.set("scope", this.scopes);
    else body.set("resource", IMAP_RESOURCE);

    const res = await fetch(this.tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    const token = (await res.json()) as TokenResponse;
    if (!res.ok || !token.access_token) {
      throw new AuthError(
        token.error_description || token.error || "Token exchange failed.",
        token.error === "invalid_scope"
          ? "This scope is not available for personal accounts on this client id."
          : undefined,
      );
    }
    return {
      accessToken: token.access_token,
      refreshToken: token.refresh_token,
      expiresAt: Date.now() + (token.expires_in ?? 3600) * 1000,
      account: accountFromIdToken(token.id_token),
      clientId: this.clientId,
      mode: this.mode,
    };
  }

  /** Ask Graph who we are (personal accounts only expose this endpoint). */
  private async discoverAccount(accessToken?: string): Promise<string | undefined> {
    const token = accessToken ?? this.readCache()[this.cacheKey()]?.accessToken ?? "";
    if (!token) return undefined;
    try {
      const res = await fetch("https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return undefined;
      const data = (await res.json()) as { mail?: string; userPrincipalName?: string };
      return data.mail ?? data.userPrincipalName;
    } catch {
      return undefined;
    }
  }

  private authorizeUrl(redirectUri: string, challenge: string, state: string): string {
    const url = new URL(
      this.mode === "graph"
        ? `${this.base}/oauth2/v2.0/authorize`
        : `${this.base}/oauth2/authorize`,
    );
    url.searchParams.set("client_id", this.clientId);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("state", state);
    if (this.mode === "graph") {
      url.searchParams.set("scope", this.scopes);
    } else {
      url.searchParams.set("resource", IMAP_RESOURCE);
      url.searchParams.set("scope", this.scopes);
    }
    return url.toString();
  }

  /** Run the device-code flow and persist the resulting tokens. */
  async login(onPrompt?: (prompt: DevicePrompt) => void): Promise<TokenSet> {    const body = new URLSearchParams({ client_id: this.clientId });
    if (this.clientSecret) body.set("client_secret", this.clientSecret);
    if (this.mode === "graph") {
      body.set("scope", this.scopes);
    } else {
      body.set("resource", IMAP_RESOURCE);
      body.set("scope", this.scopes);
    }

    const dcRes = await fetch(this.deviceCodeUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    const dc = (await dcRes.json()) as DeviceCodeResponse & TokenResponse;
    if (!dcRes.ok || !dc.device_code) {
      throw new AuthError(
        dc.error_description || dc.error || "Could not start the device-code flow.",
        "Check MSAL_CLIENT_ID / MSAL_TENANT, or switch transport (npm run auth -- --transport graph).",
      );
    }

    onPrompt?.({
      userCode: dc.user_code,
      verificationUri: dc.verification_uri,
      message: dc.message,
    });

    const tokens = await this.pollForToken(dc);
    this.writeCache(tokens);
    return tokens;
  }

  private async pollForToken(dc: DeviceCodeResponse): Promise<TokenSet> {
    const intervalMs = Math.max(dc.interval ?? 5, 1) * 1000;
    const deadline = Date.now() + (dc.expires_in ?? 900) * 1000;

    while (Date.now() < deadline) {
      await delay(intervalMs);
      const body = new URLSearchParams({
        client_id: this.clientId,
        code: dc.device_code,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      });
      if (this.clientSecret) body.set("client_secret", this.clientSecret);
      if (this.mode === "graph") body.set("scope", this.scopes);
      else body.set("resource", IMAP_RESOURCE);

      const res = await fetch(this.tokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
      const token = (await res.json()) as TokenResponse;

      if (res.ok && token.access_token) {
        return {
          accessToken: token.access_token,
          refreshToken: token.refresh_token,
          expiresAt: Date.now() + (token.expires_in ?? 3600) * 1000,
          account: accountFromIdToken(token.id_token),
          clientId: this.clientId,
          mode: this.mode,
        };
      }

      if (token.error === "authorization_pending") continue;
      if (token.error === "slow_down") {
        await delay(intervalMs);
        continue;
      }
      if (token.error === "expired_token") {
        throw new AuthError("The device code expired before sign-in completed.");
      }
      throw new AuthError(
        token.error_description || token.error || "Token request failed.",
        token.error === "invalid_client"
          ? "This client id cannot be used for personal accounts. Try --transport graph or register your own app."
          : token.error === "invalid_scope"
            ? "This scope was rejected. Personal @outlook.com accounts: use the Graph transport (MAIL_TRANSPORT=graph)."
            : undefined,
      );
    }

    throw new AuthError("Timed out waiting for sign-in.");
  }

  private async refresh(refreshToken: string): Promise<TokenSet> {
    const body = new URLSearchParams({
      client_id: this.clientId,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    });
    if (this.clientSecret) body.set("client_secret", this.clientSecret);
    if (this.mode === "graph") body.set("scope", this.scopes);
    else body.set("resource", IMAP_RESOURCE);

    const res = await fetch(this.tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    const token = (await res.json()) as TokenResponse;
    if (!res.ok || !token.access_token) {
      throw new AuthError(token.error_description || token.error || "Refresh failed.");
    }

    const cached = this.readCache()[this.cacheKey()];
    const next: TokenSet = {
      accessToken: token.access_token,
      refreshToken: token.refresh_token ?? refreshToken,
      expiresAt: Date.now() + (token.expires_in ?? 3600) * 1000,
      account: accountFromIdToken(token.id_token) ?? cached?.account,
      clientId: this.clientId,
      mode: this.mode,
    };
    this.writeCache(next);
    if (!next.account && this.mode === "graph") {
      next.account = await this.discoverAccount(next.accessToken);
      this.writeCache(next);
    }
    return next;
  }

  /** Sign-in state without triggering a login. */
  async status(): Promise<{
    signedIn: boolean;
    account?: string;
    clientId: string;
    mode: OAuthMode;
    tenant: string;
    source?: "cache" | "env";
  }> {
    const cached = this.readCache()[this.cacheKey()];
    const base = {
      signedIn: false,
      clientId: this.clientId,
      mode: this.mode,
      tenant: this.tenant,
      ...(cached ? { source: "cache" as const } : this.envRefreshToken ? { source: "env" as const } : {}),
    };
    if (!cached && !this.envRefreshToken) return base;
    try {
      const accessToken = await this.getToken();
      const after = this.readCache()[this.cacheKey()];
      return { ...base, signedIn: Boolean(accessToken), account: after?.account ?? cached?.account };
    } catch {
      return { ...base, account: cached?.account };
    }
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function b64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

interface LocalServer {
  emitter: EventEmitter;
  httpServer: http.Server;
  redirectUri: string;
}

/** Tiny HTTP listener that captures the OAuth redirect (code + state). */
function startLocalServer(port: number, expectedState: string): Promise<LocalServer> {
  const emitter = new EventEmitter();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const code = url.searchParams.get("code");
    const error = url.searchParams.get("error");
    const returnedState = url.searchParams.get("state");

    if (error) {
      res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<h2>Sign-in failed</h2><p>${error}</p>`);
      emitter.emit("error", new AuthError(`Authorization failed: ${error}`));
      return;
    }
    if (!code) {
      res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<h2>Missing authorization code</h2>");
      return;
    }
    if (expectedState && returnedState !== expectedState) {
      res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<h2>State mismatch</h2>");
      emitter.emit("error", new AuthError("State mismatch in OAuth callback."));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      `<!doctype html><html><body style="font-family:system-ui;padding:40px;text-align:center">
       <h2>✅ Signed in</h2><p>You can close this tab and return to the terminal.</p></body></html>`,
    );
    emitter.emit("authorization", code);
  });

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      const actualPort = typeof address === "object" && address ? address.port : port;
      resolve({
        emitter,
        httpServer: server,
        redirectUri: `http://localhost:${actualPort}`,
      });
    });
  });
}
