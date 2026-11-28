import fs from "node:fs";
import tls from "node:tls";

const cache = JSON.parse(fs.readFileSync(".cache/tokens.json", "utf8"));
const entry = Object.values(cache)[0] as { accessToken: string; account?: string };
const token = entry.accessToken;
const user = entry.account ?? "solaibusiness11@outlook.com";

const variants: Array<{ name: string; payload: string }> = [
  { name: "standard", payload: `user=${user}\x01auth=Bearer ${token}\x01\x01` },
  { name: "host-prefix", payload: `host=outlook.office365.com\x01user=${user}\x01auth=Bearer ${token}\x01\x01` },
  { name: "no-trailing", payload: `user=${user}\x01auth=Bearer ${token}\x01` },
];

function run(variant: { name: string; payload: string }): Promise<string> {
  return new Promise((resolve) => {
    const socket = tls.connect({ host: "outlook.office365.com", port: 993, servername: "outlook.office365.com" }, () => {
      socket.write("A000 CAPABILITY\r\n");
    });
    let buf = "";
    let step = 0;
    socket.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      if (step === 0 && buf.includes("A000 OK")) {
        step = 1;
        buf = "";
        const b64 = Buffer.from(variant.payload, "utf8").toString("base64");
        socket.write(`A001 AUTHENTICATE XOAUTH2 ${b64}\r\n`);
      } else if (step === 1 && /A001 (OK|NO|BAD)/.test(buf)) {
        socket.end();
        resolve(`[${variant.name}] ${buf.trim()}`);
      }
    });
    socket.on("error", (e) => resolve(`[${variant.name}] socket error: ${e.message}`));
    socket.setTimeout(20000, () => {
      socket.destroy();
      resolve(`[${variant.name}] timeout`);
    });
  });
}

for (const v of variants) {
  console.log(await run(v));
}
