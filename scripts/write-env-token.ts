/** Writes MAIL_REFRESH_TOKEN into .env (no BOM, keeps comments intact). */
import fs from "node:fs";

const cache = JSON.parse(
  fs.readFileSync(".cache/tokens.json", "utf8").replace(/^\uFEFF/, ""),
);
const entry = Object.values(cache).find(
  (t: { mode?: string }) => t.mode === "graph",
) as { refreshToken?: string } | undefined;

if (!entry?.refreshToken) {
  throw new Error("No graph refresh token found in .cache/tokens.json");
}

const line = `MAIL_REFRESH_TOKEN=${entry.refreshToken}`;

const file = ".env";
let text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
text = text.replace(/^\uFEFF/, "");

if (/^MAIL_REFRESH_TOKEN=.*$/m.test(text)) {
  text = text.replace(/^MAIL_REFRESH_TOKEN=.*$/m, line);
} else {
  if (!text.endsWith("\n")) text += "\n";
  text += `\n# --- Permanent credential (issued by \`npm run token -- --env\`) ---\n${line}\n`;
}

fs.writeFileSync(file, text, { encoding: "utf8" });
console.log("wrote MAIL_REFRESH_TOKEN into .env");
console.log("length:", entry.refreshToken.length, "chars");
