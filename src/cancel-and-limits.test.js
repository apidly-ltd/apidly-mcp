// @ts-nocheck
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { main } from "./main.js";
import { createServer } from "./protocol.js";

const KEY = "apidly_test_key_do_not_leak";
const tick = () => new Promise((r) => setTimeout(r, 20));
const until = async (cond) => {
  for (let i = 0; i < 200 && !cond(); i++) {
    await tick();
  }
};

/** Runs the whole server on a pipe; returns helpers to feed it and read what it wrote. */
function start(fetchImpl) {
  const stdin = new PassThrough();
  const out = [];
  const done = main([], {
    env: { APIDLY_API_KEY: KEY },
    stdin,
    stdout: { write: (s) => out.push(s) },
    stderr: { write: () => undefined },
    fetch: fetchImpl,
  });
  const replies = () =>
    out
      .join("")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  const send = (m) => stdin.write(`${JSON.stringify(m)}\n`);
  return { stdin, send, replies, done };
}

const listServers = (id) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name: "list_servers", arguments: {} },
});

describe("notifications/cancelled", () => {
  it("aborts the HTTP request of the named call and sends no answer for it", async () => {
    let seen;
    const fetchImpl = (_url, init) =>
      new Promise((_resolve, reject) => {
        seen = init.signal;
        init.signal.addEventListener("abort", () => reject(init.signal.reason));
      });
    const s = start(fetchImpl);
    s.send(listServers(7));
    await until(() => seen);
    expect(seen?.aborted).toBe(false);
    s.send({
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId: 7, reason: "user" },
    });
    await tick();
    expect(seen.aborted).toBe(true);
    s.send({ jsonrpc: "2.0", id: 8, method: "ping" });
    s.stdin.end();
    expect(await s.done).toBe(0);
    expect(s.replies().map((r) => r.id)).toEqual([8]);
  });

  it("does not retry a cancelled read", async () => {
    let calls = 0;
    const fetchImpl = (_url, init) =>
      new Promise((_resolve, reject) => {
        calls += 1;
        init.signal.addEventListener("abort", () => reject(init.signal.reason));
      });
    const s = start(fetchImpl);
    s.send(listServers(1));
    await until(() => calls > 0);
    s.send({
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId: 1 },
    });
    await new Promise((r) => setTimeout(r, 700));
    s.stdin.end();
    await s.done;
    expect(calls).toBe(1);
  });

  it("ignores unknown ids and leaves other calls running", async () => {
    const aborted = [];
    const fetchImpl = (url, init) =>
      new Promise((resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          aborted.push(String(url));
          reject(init.signal.reason);
        });
        setTimeout(
          () =>
            resolve(
              new Response("[]", {
                headers: { "content-type": "application/json" },
              })
            ),
          100
        );
      });
    const s = start(fetchImpl);
    s.send(listServers(1));
    s.send({
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId: 999 },
    });
    s.stdin.end();
    await s.done;
    expect(aborted).toEqual([]);
    expect(s.replies().map((r) => r.id)).toEqual([1]);
  });
});

describe("input line size", () => {
  const run = async (maxLineBytes, chunks) => {
    const input = new PassThrough();
    const out = [];
    const done = createServer({
      name: "t",
      version: "1",
      tools: [],
      maxLineBytes,
    }).serve(input, { write: (s) => out.push(s) });
    for (const c of chunks) {
      input.write(c);
    }
    input.end();
    await done;
    return out
      .join("")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  };
  const ping = (id) =>
    `${JSON.stringify({ jsonrpc: "2.0", id, method: "ping" })}\n`;

  it("answers an oversized line with a parse error and keeps serving", async () => {
    const big = `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", pad: "x".repeat(500) })}\n`;
    const replies = await run(200, [ping(0), big, ping(2)]);
    expect(replies).toHaveLength(3);
    expect(replies.filter((r) => r.result).map((r) => r.id)).toEqual([0, 2]);
    expect(replies.find((r) => r.error)).toMatchObject({
      id: null,
      error: { code: -32_700 },
    });
  });

  it("refuses a line that arrives in pieces, once, and skips to the next newline", async () => {
    const piece = "y".repeat(120);
    const replies = await run(200, [
      `{"jsonrpc":"2.0","pad":"${piece}`,
      piece,
      piece,
      `${piece}"}\n`,
      ping(5),
    ]);
    expect(replies.filter((r) => r.error)).toHaveLength(1);
    expect(replies.find((r) => r.result)?.id).toBe(5);
  });

  it("refuses an oversized last line that has no newline", async () => {
    const replies = await run(100, [`{"a":"${"z".repeat(300)}"}`]);
    expect(replies).toHaveLength(1);
    expect(replies[0].error.code).toBe(-32_700);
  });

  it("accepts a line of exactly the limit", async () => {
    const line = ping(3).trimEnd();
    const replies = await run(Buffer.byteLength(line, "utf8"), [`${line}\n`]);
    expect(replies).toEqual([{ jsonrpc: "2.0", id: 3, result: {} }]);
  });
});
