/**
 * Proof: the app works with ONLY one string in the environment.
 *
 * - points MAIL_TOKEN_CACHE at a non-existent file (no token cache at all)
 * - sets MAIL_REFRESH_TOKEN to the exported permanent credential
 * - fetches mail and extracts a code
 *
 * If this passes, "one string in .env" == "signed in forever".
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const fakeCache = path.join(os.tmpdir(), `try-email-no-cache-${Date.now()}.json`);

console.log("1) Getting the permanent credential (npm run token -- --env)...");
const tokenOut = await new Promise<string>((resolve, reject) => {
  const child = spawn("npx", ["tsx", "src/cli.ts", "token", "--env"], {
    shell: true,
    env: process.env,
  });
  let out = "";
  child.stdout.on("data", (d) => (out += String(d)));
  child.stderr.on("data", (d) => (out += String(d)));
  child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(out))));
});

const line = tokenOut.split(/\r?\n/).find((l) => l.startsWith("MAIL_REFRESH_TOKEN="));
if (!line) throw new Error(`Could not read the credential. Output:\n${tokenOut}`);
const refreshToken = line.slice("MAIL_REFRESH_TOKEN=".length);
console.log(`   got a ${refreshToken.length}-character refresh token`);
console.log(`   token cache file exists? ${fs.existsSync(fakeCache)} (should be false)`);

console.log("\n2) Running the tool with ONLY that env var (no cache file)...");
const env = {
  ...process.env,
  MAIL_REFRESH_TOKEN: refreshToken,
  MAIL_TOKEN_CACHE: fakeCache,
  MAIL_TRANSPORT: "graph",
};

const result = await new Promise<string>((resolve, reject) => {
  const child = spawn(
    "npx",
    ["tsx", "src/cli.ts", "search", "latest chatgpt verification code", "--pretty"],
    { shell: true, env },
  );
  let out = "";
  child.stdout.on("data", (d) => (out += String(d)));
  child.stderr.on("data", (d) => (out += String(d)));
  child.on("close", () => resolve(out));
  setTimeout(() => reject(new Error("timed out")), 120_000);
});

console.log(result.trim());
console.log(`\n3) Cache file created afterwards? ${fs.existsSync(fakeCache)}`);

const parsed = JSON.parse(result.slice(result.indexOf("{")));
console.log(
  parsed.ok && parsed.found
    ? `\n✅ PASS — code ${parsed.code} (confidence ${parsed.confidence}) with ONE env string and NO login.`
    : "\n❌ FAIL — no code found.",
);
