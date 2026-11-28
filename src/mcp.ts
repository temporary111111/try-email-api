#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { createApp } from "./app.js";
import { parseWhen } from "./config.js";
import { parseIntent } from "./core/query.js";
import { getProvider } from "./core/providers.js";

const app = createApp();

const server = new McpServer({ name: "outlook-mail", version: "0.1.0" });

function json(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
  };
}

server.registerTool(
  "list_messages",
  {
    title: "List latest Outlook messages",
    description:
      "Retrieve the latest messages from the configured Outlook account. Supports sender/subject/free-text filters and a time window.",
    inputSchema: {
      limit: z.number().int().min(1).max(100).optional().describe("How many messages to return (default 10)"),
      scan: z.number().int().min(1).max(200).optional().describe("How many recent messages to scan"),
      from: z.string().optional().describe("Sender filter (email or domain fragment)"),
      subject: z.string().optional().describe("Subject filter"),
      q: z.string().optional().describe("Free-text filter over subject/body/sender"),
      since: z.string().optional().describe("ISO date or duration like 2h / 7d"),
      until: z.string().optional().describe("ISO date or duration"),
      unread: z.boolean().optional().describe("Only unread messages"),
    },
  },
  async ({ limit, scan, from, subject, q, since, until, unread }) => {
    const messages = await app.service.listMessages({
      limit,
      scan,
      from,
      subject,
      body: q,
      since: parseWhen(since),
      until: parseWhen(until),
      unreadOnly: unread,
    });
    return json({ ok: true, count: messages.length, messages });
  },
);

server.registerTool(
  "get_verification_code",
  {
    title: "Get latest verification code",
    description:
      "Find the most recent verification / OTP code in the mailbox. Optionally target a provider such as chatgpt, google, microsoft, discord, steam.",
    inputSchema: {
      provider: z.string().optional().describe("Provider key, e.g. chatgpt / google / microsoft"),
      q: z.string().optional().describe("Extra free-text hints, e.g. 'chatgpt'"),
      since: z.string().optional().describe("Only look at messages newer than this (ISO date or duration)"),
      scan: z.number().int().min(1).max(200).optional().describe("How many recent messages to scan (default 30)"),
    },
  },
  async ({ provider, q, since, scan }) => {
    const profile = provider ? getProvider(provider) : undefined;
    if (provider && !profile) {
      return json({ ok: false, error: `Unknown provider "${provider}"` });
    }
    const result = await app.service.findVerificationCode({
      provider: profile,
      body: q,
      since: parseWhen(since),
      scan,
    });
    if (!result) return json({ ok: false, found: false });
    return json({
      ok: true,
      found: true,
      code: result.code,
      confidence: Number(result.confidence.toFixed(2)),
      provider: result.provider,
      message: {
        from: result.message.from,
        subject: result.message.subject,
        date: result.message.date,
      },
      candidates: result.candidates,
    });
  },
);

server.registerTool(
  "search_mail",
  {
    title: "Search mail with a natural-language request",
    description:
      'Natural-language request, e.g. "kailangan natin ng latest chatgpt verification code" or "show the latest 5 messages".',
    inputSchema: {
      query: z.string().describe("The request in plain language"),
    },
  },
  async ({ query }) => {
    const intent = parseIntent(query);
    const result = await app.service.search(intent);
    if (result.mode === "code") {
      if (!result.code) return json({ ok: false, found: false, query });
      return json({
        ok: true,
        found: true,
        query,
        code: result.code.code,
        confidence: Number(result.code.confidence.toFixed(2)),
        provider: result.code.provider,
        message: {
          from: result.code.message.from,
          subject: result.code.message.subject,
          date: result.code.message.date,
        },
      });
    }
    return json({ ok: true, query, messages: result.messages });
  },
);

server.registerTool(
  "mail_account_status",
  {
    title: "Outlook account status",
    description: "Check whether the Outlook account is signed in and which transport is active.",
    inputSchema: {},
  },
  async () => {
    const status = await app.oauth.status();
    return json({ ok: true, ...status, transport: app.transport.kind });
  },
);

await server.connect(new StdioServerTransport());
process.stderr.write("outlook-mail MCP server running on stdio\n");
