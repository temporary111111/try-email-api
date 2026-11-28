export interface ProviderProfile {
  key: string;
  name: string;
  /** Words that identify this provider inside a free-text query. */
  keywords: string[];
  /** Sender address / domain fragments. */
  fromHints: string[];
  /** Subject fragments. */
  subjectHints: string[];
  /** Expected code shapes. */
  codeLengths?: number[];
  codeKind?: "digits" | "alnum";
}

export const PROVIDERS: ProviderProfile[] = [
  {
    key: "chatgpt",
    name: "ChatGPT / OpenAI",
    keywords: ["chatgpt", "openai", "gpt"],
    fromHints: ["openai.com", "tm.openai.com"],
    subjectHints: ["chatgpt", "openai", "verification code", "verify your email"],
    codeLengths: [6, 7],
    codeKind: "digits",
  },
  {
    key: "google",
    name: "Google",
    keywords: ["google", "gmail"],
    fromHints: ["google.com", "accounts.google.com", "no-reply@google.com"],
    subjectHints: ["google", "verification code", "gmail"],
    codeLengths: [6],
    codeKind: "digits",
  },
  {
    key: "microsoft",
    name: "Microsoft",
    keywords: ["microsoft", "outlook", "hotmail", "live.com", "office365"],
    fromHints: ["microsoft.com", "microsoftonline.com", "account.microsoft.com", "login.live.com"],
    subjectHints: ["microsoft", "security code", "verify your email"],
    codeLengths: [6, 7],
    codeKind: "digits",
  },
  {
    key: "discord",
    name: "Discord",
    keywords: ["discord"],
    fromHints: ["discord.com", "discord.gg"],
    subjectHints: ["discord", "verification"],
    codeLengths: [6],
    codeKind: "digits",
  },
  {
    key: "facebook",
    name: "Facebook / Meta",
    keywords: ["facebook", "fb", "meta", "instagram", "whatsapp", "messenger"],
    fromHints: ["facebookmail.com", "facebook.com", "instagram.com", "whatsapp.com"],
    subjectHints: ["facebook", "instagram", "code", "confirmation"],
    codeLengths: [5, 6, 7],
    codeKind: "digits",
  },
  {
    key: "github",
    name: "GitHub",
    keywords: ["github", "git hub"],
    fromHints: ["github.com", "noreply@github.com"],
    subjectHints: ["github", "device code", "verification"],
    codeLengths: [8],
    codeKind: "digits",
  },
  {
    key: "linkedin",
    name: "LinkedIn",
    keywords: ["linkedin"],
    fromHints: ["linkedin.com"],
    subjectHints: ["linkedin", "verification"],
    codeLengths: [6],
    codeKind: "digits",
  },
  {
    key: "amazon",
    name: "Amazon",
    keywords: ["amazon", "aws", "amazonaws"],
    fromHints: ["amazon.com", "amazonaws.com"],
    subjectHints: ["amazon", "verification code", "one-time"],
    codeLengths: [6],
    codeKind: "digits",
  },
  {
    key: "netflix",
    name: "Netflix",
    keywords: ["netflix"],
    fromHints: ["netflix.com", "info.netflix.com"],
    subjectHints: ["netflix", "access code"],
    codeLengths: [4, 6],
    codeKind: "digits",
  },
  {
    key: "steam",
    name: "Steam",
    keywords: ["steam", "valve"],
    fromHints: ["steampowered.com", "steamcommunity.com", "valvesoftware.com"],
    subjectHints: ["steam", "sign-in code", "guard"],
    codeLengths: [5],
    codeKind: "alnum",
  },
  {
    key: "zoom",
    name: "Zoom",
    keywords: ["zoom"],
    fromHints: ["zoom.us", "zoom.com"],
    subjectHints: ["zoom", "verification"],
    codeLengths: [6],
    codeKind: "digits",
  },
  {
    key: "slack",
    name: "Slack",
    keywords: ["slack"],
    fromHints: ["slack.com"],
    subjectHints: ["slack", "verification code"],
    codeLengths: [6],
    codeKind: "digits",
  },
  {
    key: "dropbox",
    name: "Dropbox",
    keywords: ["dropbox"],
    fromHints: ["dropbox.com"],
    subjectHints: ["dropbox", "verification code"],
    codeLengths: [5, 6],
    codeKind: "digits",
  },
  {
    key: "uber",
    name: "Uber",
    keywords: ["uber", "lyft"],
    fromHints: ["uber.com", "lyft.com"],
    subjectHints: ["uber", "verification code"],
    codeLengths: [4, 6],
    codeKind: "digits",
  },
  {
    key: "tiktok",
    name: "TikTok",
    keywords: ["tiktok"],
    fromHints: ["tiktok.com"],
    subjectHints: ["tiktok", "verification code"],
    codeLengths: [6],
    codeKind: "digits",
  },
  {
    key: "x",
    name: "X / Twitter",
    keywords: ["twitter", "x.com"],
    fromHints: ["twitter.com", "x.com"],
    subjectHints: ["twitter", "verification code"],
    codeLengths: [6, 7],
    codeKind: "digits",
  },
  {
    key: "paypal",
    name: "PayPal",
    keywords: ["paypal"],
    fromHints: ["paypal.com"],
    subjectHints: ["paypal", "security code", "verification code"],
    codeLengths: [6, 8],
    codeKind: "digits",
  },
  {
    key: "binance",
    name: "Binance",
    keywords: ["binance"],
    fromHints: ["binance.com"],
    subjectHints: ["binance", "verification code"],
    codeLengths: [6],
    codeKind: "digits",
  },
  {
    key: "telegram",
    name: "Telegram",
    keywords: ["telegram"],
    fromHints: ["telegram.org", "t.me"],
    subjectHints: ["telegram", "login code"],
    codeLengths: [5],
    codeKind: "digits",
  },
];

const GENERIC_SUBJECT_HINTS = [
  "verification code",
  "security code",
  "one-time code",
  "one time code",
  "access code",
  "login code",
  "confirmation code",
  "confirm your email",
  "verify your email",
  "verify your account",
  "your code",
  "otp",
  "passcode",
];

export function getProvider(key: string): ProviderProfile | undefined {
  return PROVIDERS.find((p) => p.key === key.toLowerCase());
}

/** Find the provider mentioned in a free-text query. Longest keyword wins. */
export function resolveProvider(text: string | undefined): ProviderProfile | undefined {
  if (!text) return undefined;
  const lower = text.toLowerCase();
  let best: { profile: ProviderProfile; length: number } | undefined;
  for (const profile of PROVIDERS) {
    for (const keyword of profile.keywords) {
      if (lower.includes(keyword) && (!best || keyword.length > best.length)) {
        best = { profile, length: keyword.length };
      }
    }
  }
  return best?.profile;
}

export function genericSubjectHints(): string[] {
  return GENERIC_SUBJECT_HINTS;
}
