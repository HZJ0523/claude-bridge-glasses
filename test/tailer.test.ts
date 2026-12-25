import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { appendFile, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { sleep, waitFor } from "./helpers/wait.ts";
import { tailTranscript, type ParsedBlock } from "../src/claude/transcript.ts";

const USER = (n: number) => JSON.stringify({ type: "user", uuid: `u-${n}`, isSidechain: false, message: { role: "user", content: `第 ${n} 条` }, origin: { kind: "human" } });
const PAD = JSON.stringify({ type: "pad", data: "x".repeat(5000) });

function drain(got: ParsedBlock[], want: number): Promise<void> {
  return waitFor(() => got.filter((b) => b.kind === "user_text").length >= want, 4000);
}

// 读流的替身：检查建读流时拿到的是 stream，它交出 first 这一块，然后出错（fail）或者停住（hold）；再下一次建流才换回真的读流。
// 跟读是通过 node:fs 默认导出上的 createReadStream 建读流的，所以这里替换才生效。
function standIn(t: TestContext, first: string, after: "fail" | "hold"): PassThrough {
  const real = fs.createReadStream;
  const stream = new PassThrough();
  let firstCall = true;
  t.mock.method(fs, "createReadStream", (...[p, options]: Parameters<typeof fs.createReadStream>): PassThrough | fs.ReadStream => {
    if (!firstCall) return real(p, options);
    firstCall = false;
    stream.write(first);
    // 检查已经在这条流上读了（for await 挂上了出错处理）之后再出错
    if (after === "fail") setImmediate(() => stream.destroy(Object.assign(new Error("文件被占用"), { code: "EBUSY" })));
    return stream;
  });
  return stream;
}

test("tailer: delivers appended lines once, waits for a newline, survives a rewrite", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "cb-tail-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "t.jsonl");
  await writeFile(file, USER(1) + "\n" + USER(2) + "\n");
  const got: ParsedBlock[] = [];
  const rewrites: boolean[] = [];
  const tailer = tailTranscript(file, { intervalMs: 20, onBlocks: (e) => { got.push(...e.blocks); if (e.rewritten) rewrites.push(true); } });
  t.after(() => tailer.stop());
  await sleep(60);
  await appendFile(file, USER(3) + "\n" + USER(4));          // 第 4 条还没写完（没有换行）
  await drain(got, 1);                                            // 文件里原有的两条不算：从末尾开始跟
  assert.deepEqual(got.map((b) => b.uuid), ["u-3"]);
  await appendFile(file, "\n");
  await drain(got, 2);
  // 标题写回文件头：整份文件被改写，末尾多了一条
  const title = JSON.stringify({ type: "ai-title", aiTitle: "新标题" }) + "\n";
  const body = await readFile(file, "utf8");
  await writeFile(file, title + body + USER(5) + "\n");
  await drain(got, 3);
  assert.deepEqual(got.map((b) => b.uuid), ["u-3", "u-4", "u-5"]);   // 旧的没有重复交出去
  assert.equal(rewrites.length >= 1, true);
  tailer.stop();
  const before = got.length;
  await appendFile(file, USER(6) + "\n");
  await sleep(80);
  assert.equal(got.length, before);
});

test("tailer: starts on a file that does not exist yet and re-reads a truncated one", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "cb-tail-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "new.jsonl");
  const got: ParsedBlock[] = [];
  const tailer = tailTranscript(file, { intervalMs: 20, missingIntervalMs: 40, onBlocks: (e) => got.push(...e.blocks) });
  t.after(() => tailer.stop());
  await writeFile(file, PAD + "\n" + USER(1) + "\n");
  await drain(got, 1);
  // 文件先被截短、再被重写：旧内容去重，新内容只交一次
  await writeFile(file, USER(1) + "\n");
  await sleep(120);
  await appendFile(file, USER(2) + "\n");
  await drain(got, 2);
  assert.deepEqual(got.map((b) => b.uuid), ["u-1", "u-2"]);
});

test("tailer: a check whose read fails midway delivers nothing, and the next check delivers the lines", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "cb-tail-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "t.jsonl");
  await writeFile(file, USER(1) + "\n");
  const batches: ParsedBlock[][] = [];
  const got: ParsedBlock[] = [];
  const tailer = tailTranscript(file, { intervalMs: 20, onBlocks: (e) => { batches.push(e.blocks); got.push(...e.blocks); } });
  t.after(() => tailer.stop());
  await sleep(60);                                             // 第一遍扫完，u-1 已记为见过
  standIn(t, USER(2) + "\n", "fail");                           // 接下来的读流交出第一条新行之后出错，再下一次换回真的
  await appendFile(file, USER(2) + "\n" + USER(3) + "\n");
  await drain(got, 1);
  await sleep(80);                                             // 再过几次检查，看还有没有别的批次
  // 出错的那一次没有调用 onBlocks（没有把第一条记成「见过」）；下一次检查把两条新行一起交出来，之后再没有
  assert.deepEqual(batches.map((b) => b.map((x) => x.uuid)), [["u-2", "u-3"]]);
});

test("tailer: a multi-byte character split across a read chunk survives", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "cb-tail-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "t.jsonl");
  await writeFile(file, USER(1) + "\n");
  const got: ParsedBlock[] = [];
  const tailer = tailTranscript(file, { intervalMs: 20, onBlocks: (e) => got.push(...e.blocks) });
  t.after(() => tailer.stop());
  await sleep(60);
  // 新的一行：content 是一串 ASCII 后面跟「汉字」。ASCII 的个数让「汉」的三个字节正好跨在读取块（64 KiB）的边上：
  // 这次读取从文件的第 start 个字节开始，「汉」的第一个字节落在这次读取的第 65534 个字节上。
  const line = (ascii: number): string => JSON.stringify({ type: "user", uuid: "u-2", isSidechain: false, message: { role: "user", content: "x".repeat(ascii) + "汉字" }, origin: { kind: "human" } }) + "\n";
  const hanOffset = (text: string): number => Buffer.byteLength(text.slice(0, text.indexOf("汉字")));   // 「汉」第一个字节在行里的偏移
  const start = Buffer.byteLength(USER(1) + "\n");
  const ascii = 65534 - start - hanOffset(line(0));
  const expected = "x".repeat(ascii) + "汉字";
  await appendFile(file, line(ascii));
  await drain(got, 1);
  assert.equal(start + hanOffset(line(ascii)), 65534);
  const text = got[0].kind === "user_text" ? got[0].text : null;
  assert.equal(text, expected);                                 // 逐字相等
  assert.equal(text?.includes("\uFFFD") ?? true, false);         // 没有 U+FFFD
});

test("tailer: a file that disappears and comes back is re-read once", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "cb-tail-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "t.jsonl");
  await writeFile(file, USER(1) + "\n" + USER(2) + "\n");
  const got: ParsedBlock[] = [];
  const rewrites: boolean[] = [];
  const tailer = tailTranscript(file, { intervalMs: 20, missingIntervalMs: 40, onBlocks: (e) => { got.push(...e.blocks); rewrites.push(e.rewritten); } });
  t.after(() => tailer.stop());
  await sleep(60);
  await rm(file);
  await sleep(120);                                             // 过了 missingIntervalMs，跟读已经发现文件不见了
  // 原来的内容加一条新的写进同目录的临时文件，再用 rename 换回原来的路径：直接写入会先截断成空文件再写内容，
  // 检查落在这中间看到的是空文件，就会多交一批空的 rewritten: true。
  const back = path.join(dir, "back.jsonl");
  await writeFile(back, USER(1) + "\n" + USER(2) + "\n" + USER(3) + "\n");
  await rename(back, file);
  await drain(got, 1);
  await sleep(80);                                              // 之后的检查不会再交一次
  assert.deepEqual(got.map((b) => b.uuid), ["u-3"]);            // 新的一条只交一次，旧的不重复交出
  assert.deepEqual(rewrites, [true]);
});

test("tailer: stop() during a check delivers nothing from that check", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "cb-tail-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "t.jsonl");
  await writeFile(file, USER(1) + "\n");
  const got: ParsedBlock[] = [];
  const tailer = tailTranscript(file, { intervalMs: 20, onBlocks: (e) => got.push(...e.blocks) });
  t.after(() => tailer.stop());
  await sleep(60);
  const slow = standIn(t, USER(2) + "\n", "hold");               // 读流交出第一行之后停住
  await appendFile(file, USER(2) + "\n" + USER(3) + "\n");
  await sleep(40);                                              // 一次检查挂在读流上
  tailer.stop();
  slow.end(USER(3) + "\n");                                     // 让流把剩下的数据交出来
  await sleep(80);
  assert.equal(got.length, 0);                                  // 挂着的那次检查什么都没交，测试也正常结束（没有计时器留下）
});
