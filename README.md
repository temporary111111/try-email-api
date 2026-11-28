# try-email-api

Retrieve Outlook mail and pull out verification codes — usable from a CLI, a local HTTP API, or an MCP server (so any AI agent can call it).

Example request: *"kailangan natin ng latest chatgpt verification code"* → the tool scans recent inbox messages, ranks them by relevance, extracts the OTP, and returns it as JSON.

**Status: working end-to-end** against a personal `@outlook.com` account (Microsoft Graph, delegated `Mail.Read`).

---

## Features

- **Two transports**
  - `graph` — Microsoft Graph API (`Mail.Read`, delegated). **Default — works with personal @outlook.com.**
  - `imap` — Outlook IMAP over OAuth2 (v1 `resource` flow). For M365 work accounts; personal accounts usually get `AUTHENTICATE failed` from Exchange.
- **One browser sign-in** — OAuth2 Authorization Code + PKCE against a local `http://localhost` listener. The browser redirects back to the tool, which captures the token automatically. **No device code to type, no app registration, no secrets.**
- **Natural-language requests** — `npm run search -- "latest chatgpt verification code"`
- **Provider-aware ranking** — built-in profiles for ChatGPT/OpenAI, Google, Microsoft, Discord, Meta, GitHub, Steam, … (add your own in `src/core/providers.ts`).
- **Robust code extraction** — understands phrasing (`"verification code is 123456"`, `"code: 123456"`, `"temporary verification code to continue: 123456"`, `"123456 is your code"`), rejects years/prices/order ids, supports alphanumeric (Steam-style) codes.
- **Three ways to consume**
  - CLI (single JSON document per run — agent-friendly)
  - Local HTTP API (`127.0.0.1:8790`)
  - MCP server over stdio (native tool-calling for AI agents)

---

## 1. Requirements

- Node.js 20+ (developed on v26)
- A Microsoft / Outlook account
- **No Azure subscription, no app registration, no credit card**

## 2. Configure

```bash
copy .env.example .env       # Windows PowerShell: Copy-Item .env.example .env
```

`.env`:

```dotenv
MSAL_CLIENT_ID=              # leave empty — a public client id is used
MSAL_TENANT=common
MAIL_TRANSPORT=graph
```

## 3. Sign in

```bash
npm run auth
```

The command prints a Microsoft sign-in URL (also saved to `.cache/auth-url.txt`) and waits for your browser to redirect back to `http://localhost:<port>`. Open the URL in **your own browser** (any profile), pick your account, accept the consent screen, and the tool captures the token automatically.

Tokens (access + refresh) are cached in `.cache/tokens.json`, so this is needed only occasionally (roughly every 60–90 days).

> Add `--open` to launch the URL in your default browser automatically (off by default, because many people keep several browser profiles).

## 3b. 🔑 Turn it into a permanent credential (one string)

Microsoft does **not** issue true API keys for personal Outlook mailboxes. The closest equivalent is the **OAuth refresh token** — a long-lived, self-renewing credential. Grab it and paste it into `.env`:

```bash
npm run token -- --env
# → MAIL_REFRESH_TOKEN=M.C502_...   (one long line)
```

Put that line in `.env`:

```dotenv
MAIL_REFRESH_TOKEN=M.C502_...
```

From then on the tool needs **no login, no browser, no token file** — it exchanges the refresh token for a short-lived access token on every run and caches it locally. This is what makes the tool safe to run unattended in production: mount `.env` as a secret.

```
.env (one secret)  →  access token (1 hour, auto)  →  Graph API
```

**How long is it valid?** (straight from Microsoft's docs)

| Event | Effect |
| ----- | ------ |
| Normal use | **Indefinitely.** Refresh tokens roll over on every use, so as long as the tool runs at least once every 90 days the credential stays alive. |
| 90 days with zero use | Expires — one browser sign-in needed to get a new one. |
| Password change / "sign out everywhere" | Revoked by Microsoft. |
| Revoke the app in [account.microsoft.com](https://account.microsoft.com) → Privacy & security → Manage apps | Revoked immediately. |

> The app will show up as **"Mozilla Thunderbird"** in your Microsoft account, because the public client id is Thunderbird's. You can revoke it there at any time.
>
> `MAIL_REFRESH_TOKEN` is bound to the client id that issued it. If you set a custom `MSAL_CLIENT_ID`, the token must come from that same client id (re-run `npm run auth` after changing it).

**Keeping the newest token.** Microsoft does not invalidate an old refresh token when it is redeemed, so the value in `.env` keeps working. The tool still writes the rotated token to `.cache/tokens.json` — if you want the newest one in `.env`, re-run `npm run token -- --env` and replace the line.

### Headless / CI / servers

The tool never opens a browser on its own when there is no human to click it:

| Environment | Behaviour |
| ----------- | --------- |
| Terminal (TTY) | If no credential exists, it prints a sign-in URL and waits. |
| **No TTY** (CI, cron, MCP client, Docker, scheduled task) | Fails **immediately** with `Not signed in. Set MAIL_REFRESH_TOKEN in .env…` — it does **not** hang. |

So on a server, `MAIL_REFRESH_TOKEN` is not optional — it is the only way in. Set `MAIL_ALLOW_INTERACTIVE_LOGIN=true` only if you really want the browser fallback in a non-TTY context.

## 4. Use it

### Setting up a NEW device (fresh clone)

This is the routine you will repeat on every new machine. No container, no browser, no login.

**On the old device (the one that already has access)** — copy the one credential:

```bash
npm run token -- --env
# → MAIL_REFRESH_TOKEN=M.C502_...   (one long line)
```

Put that line in your password manager / secure notes. It works on every device, because it is bound to *your account + the client id*, not to a machine.

**On the new device:**

```bash
# 1. clone
git clone https://github.com/<you>/try-email-api.git
cd try-email-api

# 2. install dependencies (Node 20+ required)
npm ci

# 3. create .env and paste the credential
npm run setup
#    -> it asks: MAIL_REFRESH_TOKEN: <paste here>
#    -> it validates against Microsoft Graph and saves it to .env

# 4. done — verify
npm run search -- "latest chatgpt verification code"
```

Step 3 can also run non-interactively (useful for scripts). The token contains `!`, `*` and `$`, which shells mangle on the command line — so put it in a file:

```bash
npm run setup -- --token-file token.txt
```

> Interactive pasting (`npm run setup`) is the safest option and the one to use by hand.

**Already have `.env`?** Then steps 1–2 are all you need — the token is already inside it.

| Situation | What you need |
| --------- | ------------- |
| Same credential, new machine | copy the `MAIL_REFRESH_TOKEN` line (from your password manager) |
| Credential lost, but you have a browser | `npm run auth` → one-time sign-in → `npm run token -- --env` |
| Credential lost, no browser | get a new one on any device that still has access |
| Token revoked (password changed) | `npm run auth` again, anywhere |

> `.env` and `.cache/` are in `.gitignore` — they never leave the machine. The GitHub repo only ever contains code.

### CLI

```bash
npm run messages -- --limit 5 --pretty
npm run code -- --provider chatgpt --pretty
npm run search -- "latest chatgpt verification code" --pretty
npm run search -- "show me the latest 5 messages"
npm run token -- --env        # print the permanent credential
npm run providers            # list known provider profiles
```

Every command prints a single JSON document, so an agent can parse it directly.
Exit code `2` means "no match found", `1` means error.

Useful flags: `--limit`, `--scan`, `--from`, `--subject`, `--q`, `--since` (ISO date or `2h`/`7d`), `--until`, `--provider`, `--transport`, `--folder`, `--unread`, `--pretty`.

### Local HTTP API

```bash
npm run serve
```

| Method | Route | Description |
| ------ | ----- | ----------- |
| GET  | `/health` | transport + sign-in status |
| GET  | `/auth/status` | account details |
| POST | `/auth/login` | starts a browser sign-in, returns the URL || GET  | `/messages?limit=10&from=&subject=&q=&since=2h&unread=true` | latest messages |
| GET  | `/code?provider=chatgpt&q=&since=1h` | latest verification code |
| POST | `/search` `{"query":"latest chatgpt verification code"}` | natural-language request |

Set `API_TOKEN` in `.env` to require `Authorization: Bearer <token>` (server binds to `127.0.0.1` by default).

### MCP server (for AI agents)

```bash
npm run mcp
```

Tools exposed: `list_messages`, `get_verification_code`, `search_mail`, `mail_account_status`.

OpenCode / Claude Desktop / any MCP client config:

```json
{
  "mcp": {
    "outlook-mail": {
      "type": "local",
      "command": ["node", "C:\\path\\to\\try-email-api\\dist\\mcp.js"],
      "environment": {
        "MAIL_TRANSPORT": "graph"
      }
    }
  }
}
```

Build first with `npm run build` (or point the command at `npx tsx src/mcp.ts`).

---

## How the code finder works

1. **Scan** the newest N messages (default 30, configurable) — Graph pulls only metadata first; bodies are fetched only for promising candidates.
2. **Rank** each message: sender match (provider domain) > subject match (`"verification code"`, provider name) > body keywords > recency.
3. **Extract** codes from the body with context-aware patterns, discarding years, prices, and IDs.
4. **Pick** the highest-scoring code and return it with a confidence score and the source message.

---

## Notes on Microsoft auth (important for personal accounts)

**Why a public client id?** Microsoft blocks *first-party* applications (Azure CLI, Office, etc.) from obtaining user consent for scopes they are not pre-authorized for:

> *The application is a first party application, the user does not have consent, and users are not permitted to consent to first party applications.*

That makes Microsoft's own public clients unusable for Graph `Mail.Read` on personal accounts. This project therefore defaults to **Mozilla Thunderbird's public client id** (`9e5f94bc-e8a4-4e73-b8be-63364c29d753`) — a third-party app whose client id is public and widely reused (Thunderbird itself, `mutt-wizard`, `oauth2ms`, `isync`).

Set `MSAL_CLIENT_ID` in `.env` to use your own app registration instead — the code path is identical.

**Why the Entra portal is not required.** Personal Microsoft accounts land in the restricted "Microsoft Services" tenant when signing in to `portal.azure.com` (`AADSTS16000`), so they cannot register apps there. The public-client route avoids the portal entirely.

**IMAP vs Graph for personal accounts.** Exchange Online IMAP rejects delegated XOAUTH2 tokens for many personal accounts (`AUTHENTICATE failed`) even when the token carries `IMAP.AccessAsUser.All`. Microsoft Graph works. Keep `MAIL_TRANSPORT=graph` for `@outlook.com` / `@hotmail.com`; use `imap` for M365 work accounts if you prefer raw mail access.

---

## Project layout

```
src/
  app.ts            # wires config + auth + transport + service
  config.ts         # .env loading, scopes, date parsing
  auth/oauth.ts     # OAuth2 PKCE browser flow + device-code fallback + token cache
  core/parse.ts     # HTML → text, verification-code extraction
  core/providers.ts # provider profiles (sender/subject hints)
  core/query.ts     # natural-language request → intent
  core/service.ts   # list / find-code / search
  transports/imap.ts
  transports/graph.ts
  cli.ts            # CLI entry
  http.ts           # local REST API
  mcp.ts            # MCP (stdio) server
scripts/            # diagnostics (debug-imap, raw-xoauth, inspect-token, test-matrix)
test/               # unit tests (node:test)
```

## Troubleshooting

| Problem | Fix |
| ------- | --- |
| `MSAL_CLIENT_ID is not set` | harmless — the public client id is used when it is empty |
| `Not signed in` | run `npm run auth` and complete the browser flow |
| `MAIL_REFRESH_TOKEN was rejected` | the token was revoked or has been unused for 90+ days → run `npm run auth`, then `npm run token -- --env` and update `.env` |
| `first party application ... not permitted to consent` | you are on a first-party client id; clear `MSAL_CLIENT_ID` to use the default public client |
| `IMAP authentication failed (XOAUTH2 rejected the token)` | personal accounts → use Graph (`MAIL_TRANSPORT=graph`) |
| `AADSTS16000` in the Entra/Azure portal | expected for personal accounts; not needed with this project |
| No code found | widen the window (`--since 7d`) or check `npm run messages` to see what arrived |
| `InteractionRequiredAuthError` | run `npm run auth` again to refresh the session |
| Env vars seem ignored | `.env` is loaded from the project root or the current working directory |
