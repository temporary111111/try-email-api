/**
 * Headless / CI behaviour check.
 *
 * Simulates a production environment:
 *   - no token cache
 *   - no MAIL_REFRESH_TOKEN
 *   - stdin is not a TTY (piped, like in CI or an MCP client)
 *
 * The tool must FAIL FAST with a helpful message instead of opening a browser
 * flow and hanging for 15 minutes.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const emptyCache = path.join(os.tmpdir(), `try-email-empty-${Date.now()}.json`);

console.log("Running the CLI with no credential and no TTY (piped stdin)...\n");

const started = Date.now();
const child = spawn(
  "npx",
  ["tsx", "src/cli.ts", "search", "latest chatgpt verification code"],
  {
    shell: true,
    env: {
      ...process.env,
      MAIL_TOKEN_CACHE: emptyCache,
      MAIL_REFRESH_TOKEN: "",
      MAIL_TRANSPORT: "graph",
      CI: "true",
    },
    stdio: ["pipe", "pipe", "pipe"],
  },
);

let out = "";
child.stdout.on("data", (d) => (out += String(d)));
child.stderr.on("data", (d) => (out += String(d)));

// Close stdin so the process sees a non-interactive stdin.
child.stdin.end();

const code = await new Promise<number>((resolve) => child.on("close", resolve));
const elapsed = Date.now() - started;

console.log(out.trim());
console.log(`\nexit code : ${code}`);
console.log(`elapsed   : ${elapsed}ms`);

const failedFast = elapsed < 30_000 && /Not signed in|MAIL_REFRESH_TOKEN/.test(out);
console.log(
  failedFast
    ? "\n✅ PASS — failed fast with a clear message (no 15-minute hang)."
    : "\n❌ FAIL — it hung or gave an unclear error.",
);
