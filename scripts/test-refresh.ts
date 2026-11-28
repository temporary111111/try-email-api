/**
 * Proves the session is self-renewing: we force the cached access token to look
 * expired, then ask the tool for mail. It must silently refresh and still work.
 */
import fs from "node:fs";

const file = ".cache/tokens.json";
const cache = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
const key = Object.keys(cache).find((k) => k.startsWith("graph:"))!;
const entry = cache[key];

console.log("BEFORE:");
console.log("  account   :", entry.account);
console.log("  expiresAt :", new Date(entry.expiresAt).toISOString());
console.log("  has refresh token:", Boolean(entry.refreshToken));

// Simulate "the access token expired 1 hour ago".
entry.expiresAt = Date.now() - 3_600_000;
fs.writeFileSync(file, JSON.stringify(cache, null, 2), "utf8");
console.log("\n→ Forcing access token to be EXPIRED. Now calling the API...\n");

const { createApp } = await import("../src/app.js");
const app = createApp({ transport: "graph" });
const messages = await app.service.listMessages({ limit: 3 });

console.log("AFTER:");
const after = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""))[key];
console.log("  expiresAt :", new Date(after.expiresAt).toISOString());
console.log("  has refresh token:", Boolean(after.refreshToken));
console.log("\nRESULT: fetched", messages.length, "messages without any login:");
for (const m of messages) console.log(`  - ${m.subject}`);
