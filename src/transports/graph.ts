import type { AppConfig } from "../config.js";
import { htmlToText } from "../core/parse.js";
import type { MailMessage, MailTransport, MessageQuery } from "../types.js";

interface GraphRecipient {
  emailAddress?: { name?: string; address?: string };
}

interface GraphMessage {
  id: string;
  subject?: string;
  from?: GraphRecipient;
  toRecipients?: GraphRecipient[];
  receivedDateTime?: string;
  bodyPreview?: string;
  hasAttachments?: boolean;
  isRead?: boolean;
  body?: { contentType?: string; content?: string };
}

function display(recipient: GraphRecipient | undefined): string {
  const address = recipient?.emailAddress?.address ?? "";
  const name = recipient?.emailAddress?.name ?? "";
  return name ? `${name} <${address}>` : address;
}

/**
 * Microsoft Graph transport (delegated Mail.Read).
 * Works for Microsoft 365 and — with a personal-account-enabled app registration —
 * for Outlook.com / Hotmail accounts too.
 */
export class GraphTransport implements MailTransport {
  readonly kind = "graph" as const;

  constructor(
    private readonly cfg: AppConfig,
    private readonly getToken: () => Promise<string>,
  ) {}

  private async request<T>(path: string, extraHeaders: Record<string, string> = {}): Promise<T> {
    const token = await this.getToken();
    const url = path.startsWith("http") ? path : `${this.cfg.graphBaseUrl}${path}`;
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...extraHeaders,
      },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Graph request failed (${res.status} ${res.statusText}): ${body.slice(0, 400)}`);
    }
    return (await res.json()) as T;
  }

  async listMessages(query: MessageQuery): Promise<MailMessage[]> {
    const limit = Math.max(query.limit ?? 10, 1);
    const params = new URLSearchParams({
      $select:
        "id,subject,from,toRecipients,receivedDateTime,bodyPreview,hasAttachments,isRead",
      $orderby: "receivedDateTime desc",
      $top: String(Math.max(limit, query.scan ?? limit)),
    });
    if (query.since) {
      params.set("$filter", `receivedDateTime ge ${new Date(query.since).toISOString()}`);
    }
    if (query.until) {
      const filter = `receivedDateTime le ${new Date(query.until).toISOString()}`;
      params.set("$filter", params.has("$filter") ? `${params.get("$filter")} and ${filter}` : filter);
    }

    const data = await this.request<{ value: GraphMessage[] }>(`/me/messages?${params}`);
    const messages = (data.value ?? []).map((m) => this.toMessage(m));

    return messages
      .filter((m) => {
        if (query.from && !m.fromAddress.toLowerCase().includes(query.from.toLowerCase())) {
          return false;
        }
        if (query.subject && !m.subject.toLowerCase().includes(query.subject.toLowerCase())) {
          return false;
        }
        if (query.unreadOnly && !m.unread) return false;
        return true;
      })
      .slice(0, limit);
  }

  async getMessage(id: string): Promise<MailMessage> {
    const data = await this.request<GraphMessage>(
      `/me/messages/${encodeURIComponent(id)}?$select=id,subject,from,toRecipients,receivedDateTime,bodyPreview,hasAttachments,isRead`,
    );
    return this.toMessage(data);
  }

  async getBody(id: string): Promise<{ text?: string; html?: string }> {
    const data = await this.request<GraphMessage>(
      `/me/messages/${encodeURIComponent(id)}?$select=body`,
      { Prefer: 'outlook.body-content-type="text"' },
    );
    const body = data.body;
    if (!body?.content) return {};
    if (body.contentType === "html") {
      return { html: body.content, text: htmlToText(body.content) };
    }
    return { text: body.content };
  }

  private toMessage(m: GraphMessage): MailMessage {
    return {
      id: m.id,
      subject: m.subject ?? "(no subject)",
      from: display(m.from),
      fromAddress: m.from?.emailAddress?.address ?? "",
      to: (m.toRecipients ?? []).map((r) => display(r)),
      date: m.receivedDateTime ?? new Date(0).toISOString(),
      preview: m.bodyPreview ?? "",
      hasAttachments: Boolean(m.hasAttachments),
      unread: m.isRead === false,
      transport: "graph",
    };
  }
}
