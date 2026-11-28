import type { ProviderProfile } from "./providers.js";
import { resolveProvider } from "./providers.js";

export type IntentMode = "code" | "messages";

export interface ParsedIntent {
  raw: string;
  mode: IntentMode;
  provider?: ProviderProfile;
  since?: Date;
  until?: Date;
  limit?: number;
  /** Remaining meaningful words, useful as free-text search terms. */
  keywords: string[];
}

const STOPWORDS = new Set([
  "a", "an", "the", "of", "for", "to", "in", "on", "at", "by", "with", "and", "or", "is", "are",
  "am", "please", "need", "needs", "want", "wants", "can", "you", "i", "me", "my", "we", "us",
  "get", "grab", "retrieve", "fetch", "pull", "show", "give", "find", "check", "look", "read",
  "latest", "newest", "new", "last", "recent", "most", "any", "some", "there", "that", "this",
  "message", "messages", "email", "emails", "mail", "mails", "inbox", "chat", "chats",
  "code", "codes", "verification", "verify", "verificationcode", "otp", "passcode", "pin",
  "token", "confirmation", "confirm", "security", "one-time", "onetime", "access", "login",
  "sign", "signin", "sign-in", "account", "kailangan", "natin", "yon", "yung", "ang", "mga",
  "is", "it", "its", "be", "been", "has", "have", "had", "was", "were", "will", "would",
]);

const CODE_HINTS = [
  "code", "codes", "otp", "verification", "verify", "passcode", "pin", "token", "passphrase",
  "confirmation", "kode", "pincode",
];

const MESSAGE_HINTS = ["message", "messages", "email", "emails", "mail", "inbox", "chat"];

function detectTimeWindow(text: string): { since?: Date; until?: Date } {
  const lower = text.toLowerCase();
  const now = new Date();

  if (/\btoday\b/.test(lower)) {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    return { since: start };
  }
  if (/\byesterday\b/.test(lower)) {
    const start = new Date(now);
    start.setDate(start.getDate() - 1);
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    return { since: start, until: end };
  }
  if (/\bthis week\b/.test(lower)) {
    const start = new Date(now);
    start.setDate(start.getDate() - 7);
    return { since: start };
  }
  if (/\blast week\b/.test(lower)) {
    const start = new Date(now);
    start.setDate(start.getDate() - 7);
    return { since: start };
  }
  if (/\blast month\b/.test(lower)) {
    const start = new Date(now);
    start.setDate(start.getDate() - 30);
    return { since: start };
  }

  const relative = /(\d+)\s*(minute|minutes|min|mins|hour|hours|hr|hrs|day|days|d)\b/.exec(lower);
  if (relative) {
    const amount = Number(relative[1]);
    const unit = relative[2]!;
    const ms = unit.startsWith("m")
      ? amount * 60_000
      : unit.startsWith("h")
        ? amount * 3_600_000
        : amount * 86_400_000;
    return { since: new Date(now.getTime() - ms) };
  }

  return {};
}

function detectLimit(text: string): number | undefined {
  const match = /\b(?:latest|newest|recent|last|last\s+\d+)\s+(\d{1,3})\b/i.exec(text);
  if (match) {
    const value = Number(match[1]);
    if (value > 0) return value;
  }
  const reverse = /\b(\d{1,3})\s+(?:latest|recent|newest)\b/i.exec(text);
  if (reverse) {
    const value = Number(reverse[1]);
    if (value > 0) return value;
  }
  return undefined;
}

/**
 * Turn a natural-language request into a structured intent.
 * Example: "kailangan natin ng latest chatgpt verification code"
 *   -> mode: "code", provider: chatgpt, limit: 1
 */
export function parseIntent(raw: string): ParsedIntent {
  const text = raw.trim();
  const lower = text.toLowerCase();

  const provider = resolveProvider(text);

  const hasCodeHint = CODE_HINTS.some((hint) => lower.includes(hint));
  const hasMessageHint = MESSAGE_HINTS.some((hint) => lower.includes(hint));
  const mode: IntentMode = hasCodeHint ? "code" : hasMessageHint ? "messages" : "code";

  const { since, until } = detectTimeWindow(text);
  const limit = detectLimit(text);

  const tokens = lower
    .split(/[^a-z0-9@._-]+/i)
    .map((t) => t.trim())
    .filter(Boolean);

  const providerWords = new Set(
    (provider?.keywords ?? []).flatMap((k) => k.toLowerCase().split(/\s+/)),
  );
  const keywords = tokens.filter(
    (token) =>
      !STOPWORDS.has(token) &&
      !providerWords.has(token) &&
      !/^\d{1,3}$/.test(token) &&
      !/^(minute|minutes|min|mins|hour|hours|hr|hrs|day|days|d|today|yesterday|week|month)$/.test(token),
  );

  return { raw: text, mode, provider, since, until, limit, keywords };
}
