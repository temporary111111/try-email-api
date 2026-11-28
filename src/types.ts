export type TransportKind = "imap" | "graph";

export interface MailMessage {
  /** Transport-specific id (IMAP UID or Graph message id). */
  id: string;
  subject: string;
  /** Display name of sender, e.g. "OpenAI <noreply@openai.com>". */
  from: string;
  /** Bare sender address, e.g. "noreply@openai.com". */
  fromAddress: string;
  to: string[];
  /** ISO timestamp. */
  date: string;
  /** Short plain-text preview (bodyPreview or first ~200 chars of body). */
  preview: string;
  hasAttachments: boolean;
  unread: boolean;
  transport: TransportKind;
}

export interface MessageQuery {
  /** How many messages to return. Default 10. */
  limit?: number;
  /** How many recent messages to scan when searching/filtering. Default 25. */
  scan?: number;
  /** Substring match against sender. */
  from?: string;
  /** Substring match against subject. */
  subject?: string;
  /** Free-text match against subject + body + sender. */
  body?: string;
  /** Earliest message date (inclusive). */
  since?: string | Date;
  /** Latest message date (inclusive). */
  until?: string | Date;
  unreadOnly?: boolean;
  /** IMAP folder to read (default INBOX). */
  folder?: string;
  /** Fetch full bodies along with the listing. */
  includeBody?: boolean;
}

export interface CodeCandidate {
  code: string;
  /** 0..1 */
  confidence: number;
  reason: string;
  /** Surrounding text where the code was found. */
  context?: string;
}

export interface VerificationCodeResult {
  code: string;
  /** 0..1 */
  confidence: number;
  provider?: string;
  message: MailMessage;
  candidates: CodeCandidate[];
  /** How many messages were scanned. */
  scanned: number;
  /** How many messages matched the query filters. */
  matched: number;
}

export interface MailTransport {
  readonly kind: TransportKind;
  /** List messages, newest first. */
  listMessages(query: MessageQuery): Promise<MailMessage[]>;
  /** Full body of one message. */
  getBody(id: string): Promise<{ text?: string; html?: string }>;
  /** Single message metadata. */
  getMessage(id: string): Promise<MailMessage>;
}
