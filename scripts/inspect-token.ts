import fs from "node:fs";

const cache = JSON.parse(fs.readFileSync(".cache/tokens.json", "utf8"));
const entry = Object.values(cache)[0] as { accessToken: string; account?: string };

const payload = JSON.parse(
  Buffer.from(entry.accessToken.split(".")[1]!, "base64url").toString("utf8"),
);
console.log("=== ACCESS TOKEN CLAIMS ===");
console.log(JSON.stringify(payload, null, 2));

const endpoints = [
  "https://outlook.office365.com/api/v2.0/me",
  "https://outlook.office365.com/api/v2.0/me/messages?$top=1",
  "https://outlook.office365.com/api/v2.0/users/solaibusiness11@outlook.com",
];

for (const url of endpoints) {
  try {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${entry.accessToken}` } });
    const body = await res.text();
    console.log(`\n=== ${url}\nstatus=${res.status}\n${body.slice(0, 300)}`);
  } catch (e) {
    console.log(`\n=== ${url}\nERROR ${String(e)}`);
  }
}
