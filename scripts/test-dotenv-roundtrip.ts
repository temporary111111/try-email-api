/**
 * Critical test for the "new device" scenario.
 *
 * Simulates a fresh clone: NO token cache, only the .env file.
 * Verifies that dotenv reads MAIL_REFRESH_TOKEN back byte-for-byte
 * (the token contains $, !, * characters that expansion could corrupt).
 */
import fs from "node:fs";

const envFile = ".env";
const cacheFile = ".cache/tokens.json";

// 1. Read the raw value from the .env file.
const raw = fs
  .readFileSync(envFile, "utf8")
  .split(/\r?\n/)
  .find((l) => l.startsWith("MAIL_REFRESH_TOKEN="))!
  .slice("MAIL_REFRESH_TOKEN=".length);

console.log("raw .env value length :", raw.length);
console.log("contains $ ?", raw.includes("$"));
console.log("contains ! ?", raw.includes("!"));
console.log("contains * ?", raw.includes("*"));

// 2. What does dotenv actually produce?
const { loadConfig } = await import("../src/config.js");
const loaded = loadConfig().refreshToken;
console.log("\ndotenv-parsed length   :", loaded?.length ?? "(undefined)");

if (loaded === raw) {
  console.log("✅ EXACT MATCH — dotenv preserved the token byte-for-byte.");
} else {
  console.log("❌ MISMATCH — dotenv changed the value!");
  console.log("   raw     :", raw.slice(0, 80), "...");
  console.log("   loaded  :", loaded?.slice(0, 80), "...");
  for (let i = 0; i < Math.max(raw.length, loaded?.length ?? 0); i++) {
    if (raw[i] !== loaded?.[i]) {
      console.log(`   first difference at index ${i}: raw=${JSON.stringify(raw[i])} loaded=${JSON.stringify(loaded?.[i])}`);
      break;
    }
  }
}
