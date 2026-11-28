import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseIntent } from "../src/core/query.js";
import { resolveProvider } from "../src/core/providers.js";

describe("parseIntent", () => {
  it("understands the ChatGPT verification-code request", () => {
    const intent = parseIntent("kailangan natin ng latest chatgpt verification code");
    assert.equal(intent.mode, "code");
    assert.equal(intent.provider?.key, "chatgpt");
  });

  it("understands a latest-messages request", () => {
    const intent = parseIntent("show me the latest 5 messages");
    assert.equal(intent.mode, "messages");
    assert.equal(intent.limit, 5);
  });

  it("understands a time window", () => {
    const intent = parseIntent("latest google verification code in the last 2 hours");
    assert.equal(intent.provider?.key, "google");
    assert.ok(intent.since);
    const minutes = (Date.now() - intent.since!.getTime()) / 60_000;
    assert.ok(minutes > 110 && minutes < 130, `unexpected window: ${minutes}`);
  });

  it("understands 'today'", () => {
    const intent = parseIntent("verification code today");
    const since = intent.since!;
    assert.equal(since.getHours(), 0);
    assert.equal(since.getMinutes(), 0);
  });

  it("keeps meaningful search terms", () => {
    const intent = parseIntent("show latest invoice messages");
    assert.equal(intent.mode, "messages");
    assert.ok(intent.keywords.includes("invoice"));
    assert.ok(!intent.keywords.includes("latest"));
  });
});

describe("resolveProvider", () => {
  it("matches providers by keyword", () => {
    assert.equal(resolveProvider("openai code")?.key, "chatgpt");
    assert.equal(resolveProvider("discord otp")?.key, "discord");
    assert.equal(resolveProvider("steam sign-in code")?.key, "steam");
    assert.equal(resolveProvider("random thing"), undefined);
  });
});
