const CLIENTS = [
  { name: "Thunderbird", id: "9e5f94bc-e8a4-4e73-b8be-63364c29d753" },
  { name: "AzureCLI", id: "04b07795-8ddb-461a-bbee-02f9e1bf7b46" },
];

type Case = { label: string; endpoint: string; params: Record<string, string> };

const CASES: Case[] = [
  {
    label: "v1 + resource outlook.office365",
    endpoint: "oauth2/devicecode",
    params: { resource: "https://outlook.office365.com/", scope: "IMAP.AccessAsUser.All offline_access" },
  },
  {
    label: "v2 + full uri office365",
    endpoint: "oauth2/v2.0/devicecode",
    params: { scope: "https://outlook.office365.com/IMAP.AccessAsUser.All offline_access" },
  },
  {
    label: "v2 + short uri outlook.office.com",
    endpoint: "oauth2/v2.0/devicecode",
    params: { scope: "outlook.office.com/IMAP.AccessAsUser.All offline_access" },
  },
  {
    label: "v2 + Graph Mail.Read",
    endpoint: "oauth2/v2.0/devicecode",
    params: { scope: "https://graph.microsoft.com/Mail.Read offline_access openid profile" },
  },
  {
    label: "v2 + Graph Mail.Read basic",
    endpoint: "oauth2/v2.0/devicecode",
    params: { scope: "https://graph.microsoft.com/Mail.Read offline_access" },
  },
];

for (const client of CLIENTS) {
  for (const authority of ["common", "consumers"]) {
    for (const c of CASES) {
      const body = new URLSearchParams({ client_id: client.id });
      for (const [k, v] of Object.entries(c.params)) body.set(k, v);
      const res = await fetch(`https://login.microsoftonline.com/${authority}/${c.endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
      const json = await res.json().catch(() => ({}));
      const ok = res.ok && Boolean(json.device_code);
      console.log(
        `${ok ? "PASS" : "FAIL"} | ${client.name.padEnd(12)} | ${authority.padEnd(10)} | ${c.label.padEnd(30)} | ${res.status} ${json.error ?? ""} ${(json.error_description ?? "").slice(0, 80)}`,
      );
    }
  }
}
