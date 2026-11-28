import type { CodeCandidate } from "../types.js";

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  hellip: "...",
  mdash: "-",
  ndash: "-",
  rsquo: "'",
  lsquo: "'",
  rdquo: '"',
  ldquo: '"',
  middot: "-",
  bull: "-",
  copy: "(c)",
  reg: "(r)",
  trade: "(tm)",
};

export function decodeEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isNaN(code) ? match : String.fromCodePoint(code);
    }
    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isNaN(code) ? match : String.fromCodePoint(code);
    }
    const named = NAMED_ENTITIES[entity.toLowerCase()];
    return named ?? match;
  });
}

/** Convert an HTML body into readable plain text. */
export function htmlToText(html: string): string {
  if (!html) return "";
  return decodeEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|tr|li|h[1-6]|table|blockquote)\s*>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function normalizeText(input: string): string {
  return input.replace(/\s+/g, " ").trim();
}

function contextAround(text: string, index: number, length: number, radius = 45): string {
  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + length + radius);
  return normalizeText(text.slice(start, end));
}

const CONTEXT_PATTERNS: Array<{ re: RegExp; confidence: number; reason: string }> = [
  {
    re: /(?:verification|security|confirmation|confirm|access|login|log[\s-]?in|sign[\s-]?in|one[\s-]?time|onetime|otp|passcode|pass[\s-]?code|auth(?:entication)?|2fa|mfa)\s*(?:code|codes|pin|passcode|password|key|token)?\s*(?:is|are|=|:|-|to\s+enter|for\s+you)?\s*([0-9]{4,8})\b/gi,
    confidence: 0.9,
    reason: "code keyword followed by digits",
  },
  {
    re: /(?:code|pin|passcode|otp|token)\s*[:=]\s*([0-9]{4,8})\b/gi,
    confidence: 0.95,
    reason: "explicit code: value",
  },
  {
    re: /\b([0-9]{4,8})\s+(?:is\s+your|is\s+the)\s+(?:verification|security|login|log[\s-]?in|sign[\s-]?in|access|confirmation|one[\s-]?time|onetime)?\s*(?:code|pin|passcode|password)?/gi,
    confidence: 0.85,
    reason: "digits followed by 'is your ... code'",
  },
  {
    re: /\b(?:enter|use|type|input)\s+(?:the\s+)?(?:code|pin|passcode|security\s+code)\s+([0-9]{4,8})\b/gi,
    confidence: 0.88,
    reason: "'enter the code ...' instruction",
  },
  {
    // "verification code to continue: 228856", "security code expires in 10 minutes: 123456"
    re: /(?:verification|security|confirmation|confirm|access|login|log[\s-]?in|sign[\s-]?in|one[\s-]?time|onetime|otp|passcode|pass[\s-]?code)\s*(?:code|codes|pin|passcode|password|key|token)?(?:\s+[a-z]{1,12}){0,4}\s*[:=]?\s*([0-9]{4,8})\b/gi,
    confidence: 0.85,
    reason: "verification-code keyword with filler words before the number",
  },
];

const STANDALONE_RE = /(?<![0-9A-Za-z/\\])([0-9]{4,8})(?![0-9A-Za-z])/g;
const ALNUM_RE = /(?<![0-9A-Za-z])([A-Z0-9]{5})(?![0-9A-Za-z])/g;

function isProbableYear(digits: string): boolean {
  if (digits.length !== 4) return false;
  const year = Number(digits);
  const currentYear = new Date().getFullYear();
  return year >= currentYear - 2 && year <= currentYear + 2;
}

function looksLikeNoise(text: string, index: number, digits: string): boolean {
  const before = text.slice(Math.max(0, index - 6), index);
  const after = text.slice(index + digits.length, index + digits.length + 6);
  if (/[€$£¥₹]\s*$/.test(before)) return true; // price
  if (/^\s*[€$£¥₹]/.test(after)) return true; // price
  if (/[-/.]\s*\d/.test(after)) return true; // part of a phone / date / id
  if (/\d\s*[-/.]\s*$/.test(before)) return true;
  return false;
}

/**
 * Extract likely verification codes from a message body.
 * Returns candidates ordered by descending confidence.
 */
export function extractCodes(text: string): CodeCandidate[] {
  if (!text) return [];
  const flat = normalizeText(text);
  const candidates = new Map<string, CodeCandidate>();

  const add = (candidate: CodeCandidate) => {
    const existing = candidates.get(candidate.code);
    if (!existing || candidate.confidence > existing.confidence) {
      candidates.set(candidate.code, candidate);
    }
  };

  for (const pattern of CONTEXT_PATTERNS) {
    pattern.re.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.re.exec(flat)) !== null) {
      const code = match[1];
      if (!code) continue;
      const index = match.index + match[0].indexOf(code);
      if (looksLikeNoise(flat, index, code)) continue;
      add({
        code,
        confidence: pattern.confidence,
        reason: pattern.reason,
        context: contextAround(flat, index, code.length),
      });
    }
  }

  STANDALONE_RE.lastIndex = 0;
  let standalone: RegExpExecArray | null;
  while ((standalone = STANDALONE_RE.exec(flat)) !== null) {
    const code = standalone[1];
    if (!code) continue;
    const index = standalone.index;
    if (looksLikeNoise(flat, index, code)) continue;
    if (isProbableYear(code)) continue;
    const confidence =
      code.length === 6 ? 0.55 : code.length === 5 ? 0.4 : code.length === 7 ? 0.35 : 0.25;
    add({
      code,
      confidence,
      reason: `standalone ${code.length}-digit number`,
      context: contextAround(flat, index, code.length),
    });
  }

  ALNUM_RE.lastIndex = 0;
  let alnum: RegExpExecArray | null;
  while ((alnum = ALNUM_RE.exec(flat)) !== null) {
    const code = alnum[1];
    if (!code) continue;
    if (!/[0-9]/.test(code) || !/[A-Z]/.test(code)) continue; // must mix letters + digits
    add({
      code,
      confidence: 0.35,
      reason: "5-character alphanumeric code",
      context: contextAround(flat, alnum.index, code.length),
    });
  }

  return [...candidates.values()].sort((a, b) => b.confidence - a.confidence);
}

/** True when the text looks like a transactional / OTP email. */
export function looksLikeVerificationMessage(text: string): boolean {
  return /(verification|security\s+code|one[-\s]?time|otp|passcode|confirm\s+your|access\s+code|login\s+code|verify)/i.test(
    text,
  );
}
