import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import type { AppConfig } from "../config.js";
import type { MailMessage, MailTransport, MessageQuery } from "../types.js";

interface Envelope {
  subject: string;
  from: string;
  fromAddress: string;
  to: string[];
  date: string;
  uid: string;
  unread: boolean;
  hasAttachments: boolean;
}

function addressOf(list: Array<{ name?: string; address?: string }> | undefined): {
  name: string;
  address: string;
} {
  const first = list?.[0];
  const address = first?.address ?? "";
  const name = first?.name ?? "";
  return { name, address };
}

function toIsoDate(value: Date | string | undefined): string {
  if (!value) return new Date(0).toISOString();
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString();
}

function isConnectionError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /ECONNRESET|socket|connection|not connected|closed|timeout|ETIMEDOUT|EPIPE/i.test(message);
}

/** imapflow throws terse errors like "Command failed" — surface the server response. */
function enrichImapError(err: unknown): Error {
  if (!err || typeof err !== "object") return err instanceof Error ? err : new Error(String(err));
  const candidate = err as {
    responseStatus?: string;
    responseText?: string;
    message?: string;
    authenticationFailed?: boolean;
  };
  if (candidate.authenticationFailed) {
    return new Error(
      "IMAP authentication failed (XOAUTH2 rejected the token). Personal @outlook.com accounts often cannot use IMAP OAuth — use the Graph transport instead: MAIL_TRANSPORT=graph",
    );
  }
  if (candidate.responseStatus || candidate.responseText) {
    const detail = [candidate.responseStatus, candidate.responseText].filter(Boolean).join(": ");
    return new Error(`IMAP error — ${detail}`);
  }
  return err instanceof Error ? err : new Error(String(err));
}

/**
 * IMAP transport for Outlook / Microsoft 365 / Outlook.com.
 * Authenticated with an OAuth2 access token (XOAUTH2 handled by imapflow).
 */
export class ImapTransport implements MailTransport {
  readonly kind = "imap" as const;
  private client?: ImapFlow;
  private user?: string;

  constructor(
    private readonly cfg: AppConfig,
    private readonly getToken: () => Promise<string>,
    private readonly getUser: () => Promise<string | undefined>,
  ) {}

  private async resolveUser(): Promise<string> {
    if (this.user) return this.user;
    const user = this.cfg.accountHint ?? (await this.getUser());
    if (!user) {
      throw new Error(
        "No IMAP username known. Set MAIL_USERNAME or run the auth flow so the account email can be discovered.",
      );
    }
    this.user = user;
    return user;
  }

  private async connect(): Promise<ImapFlow> {
    const accessToken = await this.getToken();
    const user = await this.resolveUser();
    const client = new ImapFlow({
      host: this.cfg.imap.host,
      port: this.cfg.imap.port,
      secure: this.cfg.imap.secure,
      auth: { user, accessToken },
      logger: false,
      clientInfo: { name: "try-email-api", version: "0.1.0" },
    });
    try {
      await client.connect();
    } catch (err) {
      throw enrichImapError(err);
    }
    this.client = client;
    return client;
  }

  private async disconnect(): Promise<void> {
    const client = this.client;
    this.client = undefined;
    if (!client) return;
    await client.logout().catch(() => undefined);
  }

  /** Run an operation with a connected client; reconnects once if the socket dropped. */
  private async withClient<T>(fn: (client: ImapFlow) => Promise<T>): Promise<T> {
    const client = this.client ?? (await this.connect());
    try {
      return await fn(client);
    } catch (err) {
      if (!isConnectionError(err)) throw enrichImapError(err);
      await this.disconnect();
      const retried = await this.connect();
      return await fn(retried);
    }
  }

  private async fetchEnvelopes(client: ImapFlow, uids: number[]): Promise<Envelope[]> {
    const envelopes: Envelope[] = [];
    for await (const msg of client.fetch(
      uids,
      {
        envelope: true,
        flags: true,
        internalDate: true,
        bodyStructure: true,
        uid: true,
      },
      { uid: true },
    )) {
      const from = addressOf(msg.envelope?.from);
      const to = (msg.envelope?.to ?? [])
        .map((a) => (a.address ? `${a.name ? `${a.name} <${a.address}>` : a.address}` : ""))
        .filter(Boolean);
      envelopes.push({
        subject: msg.envelope?.subject ?? "(no subject)",
        from: from.name ? `${from.name} <${from.address}>` : from.address,
        fromAddress: from.address,
        to,
        date: toIsoDate(msg.envelope?.date ?? msg.internalDate),
        uid: String(msg.uid),
        unread: msg.flags ? !msg.flags.has("\\Seen") : false,
        hasAttachments: detectAttachments(msg.bodyStructure),
      });
    }
    envelopes.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    return envelopes;
  }

  async listMessages(query: MessageQuery): Promise<MailMessage[]> {
    const scan = Math.max(query.scan ?? query.limit ?? 25, 1);
    const limit = Math.max(query.limit ?? 10, 1);
    const since = query.since ? new Date(query.since) : new Date(Date.now() - 90 * 86_400_000);
    const until = query.until ? new Date(query.until) : undefined;

    return this.withClient(async (client) => {
      await client.mailboxOpen(query.folder ?? "INBOX");

      const searchQuery: Record<string, unknown> = { since };
      if (query.unreadOnly) searchQuery.unseen = true;
      const uids = (await client.search(searchQuery, { uid: true })) ?? [];
      if (!Array.isArray(uids) || uids.length === 0) return [];

      // UIDs are ascending; take the most recent slice, then sort newest-first.
      const slice = uids.slice(Math.max(0, uids.length - Math.max(scan, limit)));
      const envelopes = await this.fetchEnvelopes(client, slice);

      const filtered = envelopes.filter((env) => {
        if (query.from && !env.fromAddress.toLowerCase().includes(query.from.toLowerCase())) {
          return false;
        }
        if (query.subject && !env.subject.toLowerCase().includes(query.subject.toLowerCase())) {
          return false;
        }
        const date = new Date(env.date).getTime();
        if (Number.isFinite(date)) {
          if (since.getTime() && date < since.getTime()) return false;
          if (until && date > until.getTime()) return false;
        }
        return true;
      });

      return filtered.slice(0, limit).map((env) => this.toMessage(env));
    });
  }

  async getMessage(id: string): Promise<MailMessage> {
    const uid = Number(id);
    if (!Number.isFinite(uid)) throw new Error(`Invalid IMAP uid: ${id}`);
    return this.withClient(async (client) => {
      await client.mailboxOpen("INBOX");
      const envelopes = await this.fetchEnvelopes(client, [uid]);
      const env = envelopes[0];
      if (!env) throw new Error(`Message ${id} not found.`);
      return this.toMessage(env);
    });
  }

  async getBody(id: string): Promise<{ text?: string; html?: string }> {
    const uid = Number(id);
    if (!Number.isFinite(uid)) throw new Error(`Invalid IMAP uid: ${id}`);
    return this.withClient(async (client) => {
      await client.mailboxOpen("INBOX");
      for await (const msg of client.fetch(uid, { source: true }, { uid: true })) {
        if (!msg.source) break;
        const parsed = await simpleParser(msg.source);
        return {
          text: parsed.text ?? undefined,
          html: typeof parsed.html === "string" ? parsed.html : undefined,
        };
      }
      return {};
    });
  }

  async close(): Promise<void> {
    await this.disconnect();
  }

  private toMessage(env: Envelope): MailMessage {
    return {
      id: env.uid,
      subject: env.subject,
      from: env.from,
      fromAddress: env.fromAddress,
      to: env.to,
      date: env.date,
      preview: "",
      hasAttachments: env.hasAttachments,
      unread: env.unread,
      transport: "imap",
    };
  }
}

function detectAttachments(structure: unknown): boolean {
  if (!structure || typeof structure !== "object") return false;
  const node = structure as {
    type?: string;
    childNodes?: unknown[];
    disposition?: string;
  };
  if (node.disposition === "attachment") return true;
  if (node.childNodes?.length) return node.childNodes.some((child) => detectAttachments(child));
  return false;
}
