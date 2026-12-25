import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import net from "node:net";
import { sleep, waitFor } from "./helpers/wait.ts";
import { connect, openSocket, type RawSocket } from "../client/mock-client.ts";
import { FakeSession } from "../src/claude/fake-session.ts";
import { FATAL_NOTICE, Bridge } from "../src/bridge.ts";
import type { RelayFrame } from "../src/protocol.ts";
import { Relay, UNEXPECTED_FAILURE_MESSAGE, type RelayOptions } from "../src/relay.ts";
import { AuditLog } from "../src/store.ts";

const TOKEN = "a".repeat(64);
const ID8 = "500cdf9a";

async function startRelay(t: TestContext, extra: Partial<RelayOptions> = {}) {
  const session = new FakeSession();
  const bridge = new Bridge(session);
  await bridge.start();
  const dir = await mkdtemp(path.join(tmpdir(), "cb-relay-"));
  const audit = new AuditLog(dir);
  const relay = new Relay({ host: "127.0.0.1", port: 0, token: TOKEN, bridge, audit, version: "0.1.0", projectRoot: dir, helloTimeoutMs: 300, promptMinIntervalMs: 300, ...extra });
  const port = await relay.listen();
  t.after(() => relay.close());   // 先关中继再删目录：close() 会把还连着的连接记一条 disconnect
  t.after(() => rm(dir, { recursive: true, force: true }));
  relay.setSession({ id: ID8, title: "示例对话", cwd: "C:\\tmp", running: true });
  return { session, bridge, relay, audit, url: `ws://127.0.0.1:${port}` };
}
const prompt = (id: string, text: string) => ({ v: 1, type: "prompt", id, text }) as const;

test("relay: a wrong token closes with 4401 and the audit never contains the token", async (t) => {
  const { url, audit } = await startRelay(t);
  await assert.rejects(connect(url, "0".repeat(64)), /4401/);
  const text = await readFile(audit.path, "utf8");
  assert.equal(text.includes(TOKEN), false);
  assert.equal((text.match(/auth_fail/g) ?? []).length, 1);      // 这次失败的连接只记一次
});

test("relay: hello must come first and in time", async (t) => {
  const { url } = await startRelay(t);
  const early = await openSocket(url);
  early.send(JSON.stringify({ v: 1, type: "ping", nonce: "x" }));      // 还没打招呼
  assert.equal(await early.closed, 4401);
  const silent = await openSocket(url);
  assert.equal(await silent.closed, 4401);                            // 300 毫秒内没有 hello
  const garbage = await openSocket(url);
  garbage.send("not json");                                           // 鉴权通过之前的畸形帧
  assert.equal(await garbage.closed, 4401);
});

test("relay: bad frames only close the offending client", async (t) => {
  const { url, bridge } = await startRelay(t);
  const good = await connect(url, TOKEN);
  const badFrames: Array<(s: RawSocket) => void> = [
    (s) => s.send("not json"),
    (s) => s.send(JSON.stringify({ v: 2, type: "interrupt" })),
    (s) => s.ws.send(Buffer.from([1, 2, 3])),
    (s) => s.send(JSON.stringify({ v: 1, type: "ping", nonce: "x".repeat(20_000) })),     // 超过 16 KiB
  ];
  for (const send of badFrames) {
    const bad = await openSocket(url);
    await bad.sendHello(TOKEN);
    send(bad);
    assert.ok([4402, 1006, 1009].includes(await bad.closed), "只有发坏帧的这个连接被断开");
  }
  bridge.setNotice("另一个客户端还在");
  const state = await good.waitFor((f) => f.type === "state" && f.state.notice === "另一个客户端还在", "the other client still gets state");
  assert.equal(state.type, "state");
});

test("relay: an unknown type gets an error frame and the connection stays open", async (t) => {
  const { url } = await startRelay(t);
  const s = await openSocket(url);
  await s.sendHello(TOKEN);
  const got: RelayFrame[] = [];
  s.ws.on("message", (data) => { got.push(JSON.parse(String(data))); });
  s.send(JSON.stringify({ v: 1, type: "explode" }));
  await waitFor(() => got.some((f) => f.type === "error"));
  const err = got.find((f) => f.type === "error");
  assert.equal(err?.type === "error" && err.code, "bad_request");
  s.send(JSON.stringify({ v: 1, type: "ping", nonce: "still-here" }));
  await waitFor(() => got.some((f) => f.type === "pong"));
});

test("relay: prompt, rate limit, busy and interrupt reach the bridge", async (t) => {
  const { url, session } = await startRelay(t);
  const c = await connect(url, TOKEN);
  const first = c.frames[0];
  assert.equal(first.type === "welcome" && first.session.id, ID8);
  assert.equal(first.type === "welcome" && first.state.phase, "idle");
  c.send(prompt("p1", "你好"));
  await c.waitFor((f) => f.type === "state" && f.state.phase === "working", "working");
  c.send(prompt("p2", "太快"));
  const limited = await c.waitFor((f) => f.type === "error" && f.code === "rate_limited", "rate_limited");
  assert.equal(limited.type === "error" && limited.refId, "p2");
  await sleep(350);
  c.send(prompt("p3", "还在跑"));
  await c.waitFor((f) => f.type === "error" && f.code === "busy", "busy");
  c.send({ v: 1, type: "interrupt" });
  await waitFor(() => session.interrupts === 1);
  session.emit({ type: "turn_end", status: "interrupted" });
  await c.waitFor((f) => f.type === "turn_end" && f.status === "interrupted", "turn_end");
  c.send({ v: 1, type: "ping", nonce: "n1" });
  const pong = await c.waitFor((f) => f.type === "pong", "pong");
  assert.deepEqual(pong, { v: 1, type: "pong", nonce: "n1" });
});

test("relay: two clients get the same broadcast, and a client that reconnects mid-turn gets the same turn", async (t) => {
  const { url, session } = await startRelay(t);
  const a = await connect(url, TOKEN);
  a.send(prompt("p1", "第一条"));
  await a.waitFor((f) => f.type === "state" && f.state.phase === "working", "working");
  await a.close();
  const b = await connect(url, TOKEN);
  const c = await connect(url, TOKEN);
  const again = b.frames[0];
  assert.equal(again.type === "welcome" && again.state.phase, "working");
  assert.deepEqual(again.type === "welcome" && again.state.turn, { n: 1, origin: "glasses", prompt: "第一条" });
  session.emit({ type: "activity", source: "main", kind: "tool", tool: "Bash", text: "npm test" });
  for (const client of [b, c]) {
    const f = await client.waitFor((x) => x.type === "activity", "activity");
    assert.equal(f.type === "activity" && f.turn, 1);
    assert.equal(f.type === "activity" && f.tool, "Bash");
  }
});

test("relay: a long reply reaches the client clamped to 600 code points, with only the fields the protocol defines", async (t) => {
  const { url, session } = await startRelay(t);
  const c = await connect(url, TOKEN);
  c.send(prompt("p1", "长篇大论"));
  await c.waitFor((f) => f.type === "state" && f.state.phase === "working", "working");
  session.emit({ type: "turn_end", status: "ok", reply: "字".repeat(700) });
  const frame = await c.waitFor((f) => f.type === "reply", "reply");
  assert.deepEqual(frame, { v: 1, type: "reply", turn: 1, origin: "glasses", text: "字".repeat(600), truncated: true });   // 全文（fullText）不发给客户端
});

test("relay: fatal tells the clients and closes them", async (t) => {
  let reported = "";
  const { url, session } = await startRelay(t, { onFatal: (e) => { reported = e; } });
  const c = await connect(url, TOKEN);
  session.emit({ type: "fatal", error: "看不懂" });
  await c.waitFor((f) => f.type === "state" && f.state.notice === FATAL_NOTICE, "fatal notice");
  assert.equal(await c.closed, 1001);
  assert.equal(reported, "看不懂");
  await assert.rejects(connect(url, TOKEN), /1001/);              // 中继停下之后新来的连接立刻被关掉
});

test("relay: close() closes a connected client with 1001 and reports the client count", async (t) => {
  const counts: number[] = [];
  const { relay, url } = await startRelay(t, { onClients: (n) => { counts.push(n); } });
  const c = await connect(url, TOKEN);
  assert.deepEqual(counts, [1]);
  await relay.close();
  assert.equal(await c.closed, 1001);
  assert.deepEqual(counts, [1, 0]);
});

test("relay: a port that is already taken makes listen() reject with the address", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "cb-relay-"));
  const audit = new AuditLog(dir);
  const blocker = net.createServer();
  await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  const { port } = blocker.address() as net.AddressInfo;
  const second = new Relay({ host: "127.0.0.1", port, token: TOKEN, bridge: new Bridge(new FakeSession()), audit, version: "0.1.0", projectRoot: dir });
  t.after(() => second.close());
  t.after(() => new Promise<void>((resolve) => blocker.close(() => resolve())));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await assert.rejects(second.listen(), /无法监听 127\.0\.0\.1:\d+/);   // 不是挂住不返回，也不是没人处理的异常
});

test("relay: an error that is not a SessionError becomes an error frame and the relay stays up", async (t) => {
  const noted: string[] = [];
  const { url, session, audit } = await startRelay(t, { onError: (m) => { noted.push(m); } });
  session.setSend(() => Promise.reject(new Error("claude agents 的退出码是 1")));
  const c = await connect(url, TOKEN);
  c.send(prompt("p1", "你好"));
  const err = await c.waitFor((f) => f.type === "error", "error");
  assert.deepEqual(err, { v: 1, type: "error", code: "session_unavailable", message: UNEXPECTED_FAILURE_MESSAGE, refId: "p1" });
  assert.deepEqual(noted, ["claude agents 的退出码是 1"]);
  assert.ok((await readFile(audit.path, "utf8")).includes("claude agents 的退出码是 1"));   // 原因进审计
  c.send({ v: 1, type: "ping", nonce: "还活着" });
  await c.waitFor((f) => f.type === "pong", "pong");                    // 中继没有崩，连接还在
});

test("relay: every prompt result and every interrupt is audited", async (t) => {
  const { url, audit } = await startRelay(t);
  const c = await connect(url, TOKEN);
  c.send(prompt("p1", "第一条"));
  await c.waitFor((f) => f.type === "state" && f.state.phase === "working", "working");
  await sleep(350);
  c.send(prompt("p2", "第二条"));
  await c.waitFor((f) => f.type === "error" && f.code === "busy", "busy");
  c.send({ v: 1, type: "interrupt" });
  await c.waitFor((f) => f.type === "turn_end", "turn_end");
  const lines = (await readFile(audit.path, "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { kind: string; data: Record<string, unknown> });
  assert.deepEqual(lines.filter((l) => l.kind === "prompt").map((l) => l.data), [{ id: "p1", result: "ok" }, { id: "p2", result: "busy" }]);
  assert.deepEqual(lines.filter((l) => l.kind === "interrupt").map((l) => l.data), [{ by: "client", result: "ok" }]);
});

test("relay: a failing audit write is reported and the socket handler goes on", async (t) => {
  const noted: string[] = [];
  const { url, audit, session } = await startRelay(t, { onAuditError: (m) => { noted.push(m); } });
  await rm(path.dirname(audit.path), { recursive: true, force: true });   // 审计目录被删了：连接、指令、打断的审计都写不进去
  const c = await connect(url, TOKEN);                                    // 连接那一条审计失败：照样鉴权、照样 welcome
  assert.equal(c.frames[0].type, "welcome");
  c.send(prompt("p1", "你好"));
  await c.waitFor((f) => f.type === "state" && f.state.phase === "working", "working");
  c.send({ v: 1, type: "interrupt" });
  session.emit({ type: "turn_end", status: "interrupted" });
  await c.waitFor((f) => f.type === "turn_end", "turn_end");
  await c.close();
  await waitFor(() => noted.length >= 4);                            // 连接、指令、打断、断开四条都报了
  assert.equal(noted.every((m) => m.includes("ENOENT")), true);
});

test("relay: a peer that never answers the closing handshake holds neither a refusal nor close()", async (t) => {
  const { relay, url } = await startRelay(t, { helloTimeoutMs: 60, closeTimeoutMs: 50 });
  const port = Number(new URL(url).port);
  const dial = async (upgrade: boolean): Promise<net.Socket> => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    await new Promise<void>((resolve) => socket.once("connect", resolve));
    t.after(() => socket.destroy());
    if (upgrade) {
      // 完成 WebSocket 握手；之后不再说一句话，也不回关闭帧（眼镜没电、出了范围就是这样）
      const key = Buffer.from("0123456789abcdef").toString("base64");
      socket.write(`GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      const head = await new Promise<string>((resolve) => socket.once("data", (chunk) => resolve(String(chunk))));
      assert.match(head, /^HTTP\/1\.1 101/);
    }
    return socket;
  };
  const refused = await dial(true);
  await sleep(200);                                   // hello 超时已过：中继以 4401 关过它，它没有回关闭帧
  const late = await dial(true);                     // close() 的时候它还连着
  const raw = await dial(false);                     // 连上了却没发升级请求的 TCP 连接
  const started = Date.now();
  await relay.close();
  assert.ok(Date.now() - started < 1000);             // 三个都没有等 ws 的 30 秒
  for (const socket of [refused, late, raw]) socket.destroy();
});
