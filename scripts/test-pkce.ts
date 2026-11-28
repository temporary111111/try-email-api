import { createHash, randomBytes } from "node:crypto";

function b64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function test(redirectUri: string, authority: string, scope: string) {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const url = new URL(`https://login.microsoftonline.com/${authority}/oauth2/v2.0/authorize`);
  url.searchParams.set("client_id", "04b07795-8ddb-461a-bbee-02f9e1bf7b46");
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("scope", scope);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", "teststate123");

  const res = await fetch(url.toString(), { redirect: "manual" });
  const body = await res.text();
  const errs = [...body.matchAll(/AADSTS\d+[^<"]{0,160}/g)].map((m) => m[0]);
  console.log(`--- redirect_uri=${redirectUri} authority=${authority}`);
  console.log(`    status=${res.status} len=${body.length} loginPage=${/Sign in/i.test(body)}`);
  if (res.headers.get("location")) console.log(`    location=${res.headers.get("location")!.slice(0, 120)}`);
  for (const e of errs.slice(0, 3)) console.log(`    ERROR: ${e}`);
  const invalidRedirect = /AADSTS900144|AADSTS9002313|does not match/i.test(body);
  console.log(`    invalidRedirectUri=${invalidRedirect}`);
  return { redirectUri, authority, status: res.status, ok: res.status === 200 && !invalidRedirect, errors: errs.slice(0, 2) };
}

const GRAPH = "https://graph.microsoft.com/Mail.Read offline_access openid profile";
const IMAP = "IMAP.AccessAsUser.All openid profile offline_access";

const results = [];
results.push(await test("https://login.microsoftonline.com/consumers/oauth2/nativeclient", "consumers", GRAPH));
results.push(await test("http://localhost:8765", "consumers", GRAPH));
results.push(await test("https://login.microsoftonline.com/common/oauth2/nativeclient", "common", GRAPH));
results.push(await test("https://login.microsoftonline.com/consumers/oauth2/nativeclient", "consumers", IMAP));
console.log(JSON.stringify(results, null, 2));
