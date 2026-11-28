import type {
  CodeCandidate,
  MailMessage,
  MailTransport,
  MessageQuery,
  VerificationCodeResult,
} from "../types.js";
import { extractCodes, htmlToText, looksLikeVerificationMessage } from "./parse.js";
import { genericSubjectHints, type ProviderProfile } from "./providers.js";
import type { ParsedIntent } from "./query.js";

export interface CodeSearchOptions extends MessageQuery {
  provider?: ProviderProfile;
  /** How many candidate messages to fully download and parse. */
  maxBodies?: number;
}

interface ScoredMessage {
  message: MailMessage;
  relevance: { total: number; reasons: string[] };
  candidates: CodeCandidate[];
}

function containsAny(haystack: string, needles: string[]): string[] {
  const lower = haystack.toLowerCase();
  return needles.filter((needle) => lower.includes(needle.toLowerCase()));
}

/**
 * High-level mail operations shared by the CLI, HTTP API and MCP server.
 */
export class MailService {
  constructor(private readonly transport: MailTransport) {}

  get transportKind(): MailTransport["kind"] {
    return this.transport.kind;
  }

  async listMessages(query: MessageQuery = {}): Promise<MailMessage[]> {
    return this.transport.listMessages(query);
  }

  async getMessage(id: string): Promise<MailMessage> {
    return this.transport.getMessage(id);
  }

  async getBody(id: string): Promise<{ text?: string; html?: string }> {
    return this.transport.getBody(id);
  }

  /**
   * Find the most likely verification code across recent messages.
   * Scans recent mail, ranks by provider/sender/subject/body relevance and recency,
   * then extracts codes from the best candidates.
   */
  async findVerificationCode(options: CodeSearchOptions = {}): Promise<VerificationCodeResult | null> {
    const scan = Math.max(options.scan ?? 30, 1);
    const provider = options.provider;

    const messages = await this.transport.listMessages({
      scan,
      limit: scan,
      since: options.since,
      until: options.until,
      from: options.from,
      subject: options.subject,
      unreadOnly: options.unreadOnly,
      folder: options.folder,
    });

    const queryTerms = (options.body ?? "")
      .split(/\s+/)
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t.length > 2);

    const scored: ScoredMessage[] = [];
    for (const message of messages) {
      const relevance = this.relevanceOf(message, provider, queryTerms);
      if (relevance.total > 0) scored.push({ message, relevance, candidates: [] });
    }

    // If strict filters produced nothing, fall back to every scanned message.
    const pool: ScoredMessage[] =
      scored.length > 0
        ? scored
        : messages.map((message) => ({
            message,
            relevance: { total: 0, reasons: [] as string[] },
            candidates: [],
          }));

    const ordered = pool.sort((a, b) => b.relevance.total - a.relevance.total).slice(0, options.maxBodies ?? 12);

    for (const entry of ordered) {
      let bodyText = "";
      try {
        const body = await this.transport.getBody(entry.message.id);
        bodyText = [body.text, body.html ? htmlToText(body.html) : ""].filter(Boolean).join("\n");
      } catch {
        bodyText = "";
      }
      const haystack = `${entry.message.subject}\n${entry.message.from}\n${bodyText}`;
      const bodyHits = containsAny(bodyText, [
        "verification code",
        "security code",
        "one-time code",
        "one time code",
        "access code",
        "login code",
        "otp",
        "passcode",
        "confirm your email",
        "verify your email",
      ]);
      if (bodyHits.length) {
        entry.relevance.total += 2 * bodyHits.length;
        entry.relevance.reasons.push(...bodyHits.map((h) => `body mentions "${h}"`));
      }
      if (queryTerms.length) {
        const hits = containsAny(bodyText, queryTerms);
        if (hits.length) {
          entry.relevance.total += 2 * hits.length;
          entry.relevance.reasons.push(...hits.map((h) => `body mentions "${h}"`));
        }
      }
      if (looksLikeVerificationMessage(haystack)) {
        entry.relevance.total += 1;
        entry.relevance.reasons.push("looks like a verification email");
      }

      entry.candidates = extractCodes(bodyText || entry.message.preview || "");
      if (provider?.codeLengths?.length) {
        for (const candidate of entry.candidates) {
          if (provider.codeLengths.includes(candidate.code.length)) {
            candidate.confidence = Math.min(1, candidate.confidence + 0.1);
            candidate.reason += ` (${provider.name} code length)`;
          }
        }
      }
    }

    let best: { entry: ScoredMessage; candidate: CodeCandidate; score: number } | undefined;
    for (const entry of ordered) {
      const ageHours = (Date.now() - new Date(entry.message.date).getTime()) / 3_600_000;
      const recency = Number.isFinite(ageHours) ? Math.max(0, 1.5 - ageHours / 48) : 0;
      for (const candidate of entry.candidates) {
        const score = (entry.relevance.total + recency) * candidate.confidence;
        if (!best || score > best.score) {
          best = { entry, candidate, score };
        }
      }
    }

    if (!best) return null;

    const confidence = Math.max(0, Math.min(1, best.candidate.confidence * 0.7 + Math.min(0.3, best.entry.relevance.total / 10)));
    return {
      code: best.candidate.code,
      confidence,
      provider: provider?.key,
      message: best.entry.message,
      candidates: best.entry.candidates.slice(0, 5),
      scanned: messages.length,
      matched: pool.length,
    };
  }

  /** Run a natural-language request end to end. */
  async search(intent: ParsedIntent): Promise<{
    mode: ParsedIntent["mode"];
    messages?: MailMessage[];
    code?: VerificationCodeResult | null;
  }> {
    if (intent.mode === "code") {
      const code = await this.findVerificationCode({
        provider: intent.provider,
        since: intent.since,
        until: intent.until,
        body: intent.keywords.join(" "),
        scan: 30,
        limit: intent.limit ?? 1,
      });
      return { mode: "code", code };
    }

    const messages = await this.listMessages({
      limit: intent.limit ?? 10,
      scan: Math.max((intent.limit ?? 10) * 3, 20),
      since: intent.since,
      until: intent.until,
      body: intent.keywords.join(" "),
      from: intent.provider ? intent.provider.fromHints[0] : undefined,
    });
    return { mode: "messages", messages };
  }

  private relevanceOf(
    message: MailMessage,
    provider: ProviderProfile | undefined,
    queryTerms: string[],
  ): { total: number; reasons: string[] } {
    let total = 0;
    const reasons: string[] = [];

    const sender = `${message.from} ${message.fromAddress}`;
    const subject = message.subject ?? "";

    if (provider) {
      const fromHits = containsAny(sender, provider.fromHints);
      if (fromHits.length) {
        total += 4 * fromHits.length;
        reasons.push(`sender matches ${provider.name} (${fromHits.join(", ")})`);
      }
      const subjectHits = containsAny(subject, provider.subjectHints);
      if (subjectHits.length) {
        total += 3 * subjectHits.length;
        reasons.push(`subject matches ${provider.name} (${subjectHits.join(", ")})`);
      }
      const genericHits = containsAny(subject, genericSubjectHints());
      if (genericHits.length) {
        total += 2 * genericHits.length;
        reasons.push(`subject contains "${genericHits.join(", ")}"`);
      }
      const keywordHits = containsAny(`${subject} ${sender}`, provider.keywords);
      if (keywordHits.length) {
        total += 2 * keywordHits.length;
        reasons.push(`mentions ${provider.name}`);
      }
    } else {
      const genericHits = containsAny(subject, genericSubjectHints());
      if (genericHits.length) {
        total += 2 * genericHits.length;
        reasons.push(`subject contains "${genericHits.join(", ")}"`);
      }
    }

    if (queryTerms.length) {
      const hits = containsAny(`${subject} ${sender} ${message.preview ?? ""}`, queryTerms);
      if (hits.length) {
        total += 2 * hits.length;
        reasons.push(`matches query terms (${hits.join(", ")})`);
      }
    }

    return { total, reasons };
  }
}
