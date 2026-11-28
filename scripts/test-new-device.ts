/**
 * Full "new device" simulation.
 *
 * Copies the project (minus .git/.cache/.env/node_modules) into a temp folder,
 * installs nothing (we reuse node_modules via a junction), and runs the
 * documented setup flow exactly as a user would on a fresh machine.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const src = process.cwd();
const dest = path.join(os.tmpdir(), `try-email-newdevice-${Date.now()}`);

function copyDir(from: string, to: string, skip: Set<string>) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (skip.has(entry.name)) continue;
    const s = path.join(from, entry.name);
    const d = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(s, d, skip);
    else fs.copyFileSync(s, d);
  }
}

console.log(`Simulating a fresh clone at:\n  ${dest}\n`);
copyDir(src, dest, new Set([".git", ".cache", ".env", "node_modules", "dist"]));

// Reuse the installed dependencies so the simulation is quick.
fs.symlinkSync(path.join(src, "node_modules"), path.join(dest, "node_modules"), "junction");
fs.mkdirSync(path.join(dest, ".cache"), { recursive: true });

console.log("Fresh clone contents (hidden files included):");
for (const f of fs.readdirSync(dest).sort()) console.log("  " + f);
console.log(`\n.env present? ${fs.existsSync(path.join(dest, ".env"))}  (should be false)`);
console.log(`.cache/tokens.json present? ${fs.existsSync(path.join(dest, ".cache", "tokens.json"))}  (should be false)`);

function run(cmd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { shell: true, cwd: dest, env: { ...process.env, ...env } });
    let out = "";
    child.stdout.on("data", (d) => (out += String(d)));
    child.stderr.on("data", (d) => (out += String(d)));
    child.on("close", () => resolve(out));
  });
}

console.log("\n--- STEP 1: npm ci (skipped here: deps reused) ---");

console.log("\n--- STEP 2: npm run setup -- --token-file token.txt ---");
const tokenOut = await run("npx", ["tsx", "src/cli.ts", "token", "--env"], {
  // the source machine has .env with the token
});
const tokenLine = tokenOut.split(/\r?\n/).find((l) => l.startsWith("MAIL_REFRESH_TOKEN="));
const token = tokenLine?.slice("MAIL_REFRESH_TOKEN=".length) ?? "";

// The refresh token contains !, * and $ — writing it to a file is the only
// shell-safe way to move it between machines.
const tokenPath = path.join(dest, "token.txt");
fs.writeFileSync(tokenPath, token, "utf8");

const setup = await run("npx", ["tsx", "src/cli.ts", "setup", "--token-file", "token.txt"]);
console.log(setup.trim());

console.log("\n--- STEP 3: npm run search -- \"latest chatgpt verification code\" ---");
const search = await run("npx", [
  "tsx",
  "src/cli.ts",
  "search",
  "latest chatgpt verification code",
]);
console.log(search.trim().split("\n").slice(0, 4).join("\n"));

console.log(`\n.env created on the "new device"? ${fs.existsSync(path.join(dest, ".env"))}`);
