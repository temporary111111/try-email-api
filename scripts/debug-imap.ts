import fs from "node:fs";
import { ImapFlow } from "imapflow";

const cache = JSON.parse(fs.readFileSync(".cache/tokens.json", "utf8"));
const entry = Object.values(cache)[0] as { accessToken: string; account?: string };

const logger = {
  debug: (obj: unknown) => console.log("DEBUG", JSON.stringify(obj)),
  info: (obj: unknown) => console.log("INFO", JSON.stringify(obj)),
  warn: (obj: unknown) => console.log("WARN", JSON.stringify(obj)),
  error: (obj: unknown) => console.log("ERROR", JSON.stringify(obj)),
};

const client = new ImapFlow({
  host: "outlook.office365.com",
  port: 993,
  secure: true,
  auth: { user: entry.account ?? "solaibusiness11@outlook.com", accessToken: entry.accessToken },
  logger,
});

try {
  await client.connect();
  console.log("CONNECTED");
  const info = await client.getMailboxInfo?.().catch(() => undefined);
  console.log("MAILBOX INFO:", JSON.stringify(info)?.slice(0, 300));
  await client.mailboxOpen("INBOX");
  console.log("INBOX OPENED");
  const uids = await client.search({ since: new Date(Date.now() - 30 * 86400000) }, { uid: true });
  console.log("UID COUNT:", Array.isArray(uids) ? uids.length : uids);
  const list = await client.list("", "INBOX");
  console.log("LIST:", JSON.stringify(list)?.slice(0, 300));
} catch (err) {
  console.error("FAILED:", err);
  console.error("NAME:", (err as Error)?.name, "MSG:", (err as Error)?.message);
  console.error("PROPS:", Object.getOwnPropertyNames(err as object));
  const e = err as Record<string, unknown>;
  console.error("responseStatus:", e.responseStatus, "responseText:", e.responseText);
  console.error("STACK:", (err as Error)?.stack?.split("\n").slice(0, 6).join("\n"));
} finally {
  await client.logout().catch(() => undefined);
}
