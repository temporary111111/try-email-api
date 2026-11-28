import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractCodes, htmlToText, decodeEntities } from "../src/core/parse.js";

describe("htmlToText", () => {
  it("strips tags and decodes entities", () => {
    const html = `<html><head><style>.x{color:red}</style></head><body><p>Hello&nbsp;& welcome</p><p>Code: <b>123456</b></p></body></html>`;
    const text = htmlToText(html);
    assert.match(text, /Hello & welcome/);
    assert.match(text, /Code: 123456/);
    assert.doesNotMatch(text, /color:red/);
  });

  it("keeps line breaks for block elements", () => {
    assert.match(htmlToText("<p>one</p><p>two</p>"), /one\s+two/);
  });
});

describe("decodeEntities", () => {
  it("decodes numeric and named entities", () => {
    assert.equal(decodeEntities("&#65;&#x42;"), "AB");
  });
});

describe("extractCodes", () => {
  it("finds a verification code with context", () => {
    const candidates = extractCodes("Your ChatGPT verification code is 123456. It expires soon.");
    assert.equal(candidates[0]?.code, "123456");
    assert.ok((candidates[0]?.confidence ?? 0) > 0.8);
  });

  it("finds a code introduced with 'code:'", () => {
    const candidates = extractCodes("Your security code: 998877");
    assert.equal(candidates[0]?.code, "998877");
  });

  it("handles ChatGPT's 'temporary verification code to continue:' wording", () => {
    const candidates = extractCodes(
      "Enter this temporary verification code to continue:\n\n228856\n\nDidn't request a verification code? You can ignore this email.",
    );
    assert.equal(candidates[0]?.code, "228856");
    assert.ok((candidates[0]?.confidence ?? 0) > 0.8);
  });

  it("handles a code after filler words", () => {
    const candidates = extractCodes("Your verification code expires in 10 minutes: 123456");
    assert.equal(candidates[0]?.code, "123456");
  });

  it("finds a code in reversed phrasing", () => {
    const candidates = extractCodes("654321 is your verification code.");
    assert.equal(candidates[0]?.code, "654321");
  });

  it("still finds a standalone 6-digit code", () => {
    const candidates = extractCodes("Please use 424242 to continue");
    assert.equal(candidates[0]?.code, "424242");
  });

  it("ignores years", () => {
    const candidates = extractCodes("Copyright 2026 Acme Inc");
    assert.equal(candidates.length, 0);
  });

  it("ignores prices", () => {
    const candidates = extractCodes("You were charged $19.99 today");
    assert.equal(candidates.length, 0);
  });

  it("supports alphanumeric codes (Steam style)", () => {
    const candidates = extractCodes("Your Steam sign-in code: A1B2C");
    assert.ok(candidates.some((c) => c.code === "A1B2C"));
  });

  it("deduplicates the same code", () => {
    const candidates = extractCodes("Verification code 123456. Again: 123456");
    assert.equal(candidates.filter((c) => c.code === "123456").length, 1);
  });

  it("does not match digits embedded in identifiers", () => {
    const candidates = extractCodes("order id ABC123456 shipped");
    assert.equal(candidates.length, 0);
  });
});
