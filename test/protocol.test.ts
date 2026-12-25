import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { FrameError, REPLY_MAX_CHARS, clampText, encodeFrame, parseClientFrame } from "../src/protocol.ts";

test("protocol: accepts a hello and a prompt, ignoring unknown fields", () => {
  assert.deepEqual(parseClientFrame('{"v":1,"type":"hello","token":"abc","client":"glasses","extra":1}'),
    { v: 1, type: "hello", token: "abc", client: "glasses" });
  assert.deepEqual(parseClientFrame('{"v":1,"type":"prompt","id":"p1","text":"  你好  "}'),
    { v: 1, type: "prompt", id: "p1", text: "你好" });
});

test("protocol: prompt text is 1 to 2000 code points, counted by code point", () => {
  const text = (t: string) => { const f = parseClientFrame(JSON.stringify({ v: 1, type: "prompt", id: "p", text: t })); return f.type === "prompt" ? f.text : ""; };
  assert.equal(Array.from(text("字".repeat(2000))).length, 2000);
  assert.equal(Array.from(text("👍".repeat(2000))).length, 2000);
  assert.throws(() => text("字".repeat(2001)), FrameError);
});

test("protocol: shape errors", () => {
  const bad = ["not json", "[]", '{"v":2,"type":"interrupt"}', '{"type":"interrupt"}',
    '{"v":1,"type":"prompt","id":"","text":"hi"}', '{"v":1,"type":"prompt","id":"p","text":"   "}',
    '{"v":1,"type":"prompt","id":"p","text":"a\\u0000b"}', '{"v":1,"type":"ping"}',
    '{"v":1,"type":"hello","token":"t","client":"robot"}'];
  for (const raw of bad) {
    assert.throws(() => parseClientFrame(raw), (e: unknown) => e instanceof FrameError && e.kind === "shape", raw);
  }
});

test("protocol: an unknown type is reported, not treated as a shape error", () => {
  assert.throws(() => parseClientFrame('{"v":1,"type":"explode"}'),
    (e: unknown) => e instanceof FrameError && e.kind === "unknown_type");
});

test("protocol: clampText truncates by code point", () => {
  assert.deepEqual(clampText("a".repeat(600), REPLY_MAX_CHARS), { text: "a".repeat(600), truncated: false });
  const cut = clampText("👍".repeat(601), REPLY_MAX_CHARS);
  assert.equal(Array.from(cut.text).length, 600);
  assert.equal(cut.truncated, true);
});

test("protocol: encodeFrame always writes v 1", () => {
  assert.deepEqual(JSON.parse(encodeFrame({ v: 1, type: "pong", nonce: "n9" })), { v: 1, type: "pong", nonce: "n9" });
});

test("protocol: .gitignore keeps the token-bearing config out of git", async () => {
  const text = await readFile(new URL("../.gitignore", import.meta.url), "utf8");
  for (const entry of ["node_modules/", ".claude-bridge/", "glasses/**/config.js", "bridge.config.json"]) {
    assert.ok(text.includes(entry), entry);
  }
});
