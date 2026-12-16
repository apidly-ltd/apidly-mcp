// @ts-nocheck
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MAX_RESULT_CHARS } from "./constants.js";
import { createServer } from "./protocol.js";
import { buildTools, formatError, PUBLIC_OFF_TOOLS } from "./tools.js";

const KEY = "apidly_test_key_do_not_leak_42";
const stub = new Proxy({}, { get: () => () => ({}) });
const all = buildTools(stub, { allowWrites: true });

/** Every property of a schema, nested objects and array items included, as [path, schema]. */
function* properties(schema, at) {
  for (const [k, p] of Object.entries(schema.properties ?? {})) {
    yield [`${at}.${k}`, p];
    if (p.type === "object") {
      yield* properties(p, `${at}.${k}`);
    }
    if (p.items?.type === "object") {
      yield* properties(p.items, `${at}.${k}[]`);
    }
  }
}

describe("tool definitions", () => {
  it("describe every tool and every input field", () => {
    for (const t of all) {
      expect(t.description.length, t.name).toBeGreaterThan(20);
      expect(t.inputSchema.type).toBe("object");
      expect(t.inputSchema.additionalProperties, t.name).toBe(false);
      for (const [path, p] of properties(t.inputSchema, t.name)) {
        expect(
          typeof p.description === "string" && p.description.length > 3,
          path
        ).toBe(true);
      }
    }
  });

  it("mark destructive tools and make them need confirm=true", async () => {
    const destructive = all.filter((t) => t.annotations.destructiveHint);
    expect(destructive.map((t) => t.name)).toEqual(
      expect.arrayContaining([
        "destroy_server",
        "stop_server",
        "stop_all_servers",
        "recreate_server",
      ])
    );
    // Reversible edits that are only flagged (no confirm step): changing them again undoes them.
    const flagOnly = new Set([
      "unwatch_plan",
      "update_alert",
      "update_endpoint_settings",
      "set_server_label",
      "tag_servers",
    ]);
    for (const t of destructive) {
      expect(t.write, t.name).toBe(true);
      if (flagOnly.has(t.name)) {
        continue;
      }
      expect(t.inputSchema.properties.confirm?.type, t.name).toBe("boolean");
      expect(t.description, t.name).toContain("confirm=true");
      await expect(
        t.run({ serverId: "ins_1", serverName: "x" })
      ).rejects.toThrow(/confirm=true/);
    }
    for (const t of all.filter((x) => !x.write)) {
      expect(t.annotations.readOnlyHint, t.name).toBe(true);
    }
  });
});

describe("tool errors", () => {
  const apiError = (status, code, extra = {}) =>
    Object.assign(new Error("Said by the API."), {
      status,
      code,
      requestId: "req_1",
      ...extra,
    });

  it("carry the API's code on every status, the wait on 429, and no stack", () => {
    for (const status of [400, 401, 402, 403, 404, 409, 429, 500]) {
      const text = formatError(
        apiError(status, `code_${status}`, { retryAfter: 9 })
      );
      expect(text, String(status)).toContain(`HTTP ${status}, code_${status}`);
      expect(text).not.toMatch(/\n\s+at /);
    }
    expect(
      formatError(apiError(429, "rate_limited", { retryAfter: 9 }))
    ).toContain("Retry after 9 seconds");
    for (const [status, code, next] of [
      [402, "insufficient_balance", /add credit/i],
      [402, "owner_debt_elsewhere", /another organization/],
      [503, "no_capacity", /list_plans/],
      [403, "key_limit_reached", /raise the key's limit/],
      [403, "member_limit_reached", /raise the member's limit/],
      [409, "ownership_debt", /zero or above/],
      [403, "org_suspended", /contact support/],
      [409, "quote_changed", /fresh quote/],
      [409, "extension_too_long", /shorter term/],
      [409, "extension_failed", /nothing was charged/],
      [409, "reservation_failed", /nothing was charged/],
      [409, "not_reserved", /reserve it instead/],
    ]) {
      const text = formatError(apiError(status, code));
      expect(text, code).toContain(`HTTP ${status}, ${code}`);
      expect(text, code).toMatch(next);
    }
    // Every limit and balance refusal says which limit, not to retry, and links the docs.
    for (const [status, code, which] of [
      [403, "key_limit_reached", /this key reached/],
      [403, "member_limit_reached", /team member/],
      [403, "budget_reached", /monthly budget is used up/],
      [403, "hard_limit_reached", /spending limit the person set/],
      [403, "child_limit_reached", /sub-account reached/],
      [402, "insufficient_balance", /wallet/],
    ]) {
      const text = formatError(apiError(status, code));
      expect(text, code).toMatch(which);
      expect(text, code).toContain("Do not retry");
      expect(text, code).toContain(
        "/docs/agent-errors-and-retries#stop-and-ask-a-person"
      );
      expect(text, code).not.toContain("read-only");
    }
    expect(formatError(apiError(403, "forbidden"))).not.toContain("Docs:");
    // A key at its limit is not a read-only key.
    expect(formatError(apiError(403, "key_limit_reached"))).not.toContain(
      "read-only"
    );
    expect(formatError(apiError(403, "forbidden"))).toContain("read-only");
    // A role change a key may not make goes to the console, not to a wider key.
    const grant = formatError(apiError(403, "interactive_sign_in_required"));
    expect(grant).toContain("console while signed in");
    expect(grant).not.toContain("read-only");
    // The requirements a plan cannot meet are named, outside the untrusted block.
    const unmet = formatError(
      apiError(409, "constraint_unavailable", {
        details: { unmet: ["minRamGb", "staticIp", "bad key!"] },
      })
    );
    expect(unmet).toContain("(minRamGb, staticIp)");
    expect(unmet).not.toContain("bad key!");
    expect(unmet).toMatch(/Nothing was created or charged/);
    // A temporary failure says whether repeating is safe; a network failure says the request got no answer.
    expect(formatError(apiError(500, "internal"))).toMatch(/looks temporary/);
    expect(
      formatError(apiError(429, "rate_limited", { retryAfter: 4 }))
    ).not.toMatch(/looks temporary/);
    const net = Object.assign(
      new Error("No answer from x within 60 seconds."),
      {
        name: "ConnectionError",
      }
    );
    expect(formatError(net)).toMatch(/did not get an answer/);
    expect(formatError(net)).toContain("No answer from x within 60 seconds.");
    const bug = new TypeError("x is undefined");
    expect(formatError(bug)).toBe("x is undefined");
  });
});

describe("README", () => {
  it("documents every optional filter of the list tools", () => {
    const readme = readFileSync(
      new URL("../README.md", import.meta.url),
      "utf8"
    );
    const section = readme.slice(readme.indexOf("## List filters"));
    expect(section.length).toBeGreaterThan(20);
    for (const t of all.filter(
      (x) => x.name.startsWith("list_") && !(x.name in PUBLIC_OFF_TOOLS)
    )) {
      const required = new Set(t.inputSchema.required ?? []);
      const filters = Object.keys(t.inputSchema.properties).filter(
        (k) => k !== "limit" && !required.has(k)
      );
      if (filters.length === 0) {
        continue;
      }
      const row = section
        .split("\n")
        .find((l) => l.startsWith(`| \`${t.name}\` |`));
      expect(row, t.name).toBeDefined();
      for (const f of filters) {
        expect(row, `${t.name}.${f}`).toContain(`\`${f}\``);
      }
    }
  });
});

describe("README and switches that are off", () => {
  it("lists no tool of a feature production keeps off, and the tool stays registered", () => {
    const readme = readFileSync(
      new URL("../README.md", import.meta.url),
      "utf8"
    );
    for (const name of Object.keys(PUBLIC_OFF_TOOLS)) {
      expect(readme, name).not.toContain(name);
      expect(
        all.some((t) => t.name === name),
        name
      ).toBe(true);
    }
    expect(readme).not.toMatch(/reserved terms|reservation/i);
  });
});

describe("apidly-mcp over stdio", () => {
  it("starts with a local stub API and answers initialize, tools/list and tools/call", async () => {
    const seen = [];
    const http = createHttpServer((req, res) => {
      seen.push({ url: req.url, auth: req.headers.authorization });
      res.setHeader("content-type", "application/json");
      if (req.url.startsWith("/api/v1/balance")) {
        res.end(JSON.stringify({ balance: { balanceUsd: "12.50" } }));
      } else {
        res.statusCode = 404;
        res.setHeader("x-request-id", "req_stub");
        res.end(
          JSON.stringify({
            error: { code: "not_found", message: "No such server." },
          })
        );
      }
    });
    await new Promise((r) => http.listen(0, "127.0.0.1", r));
    const { port } = http.address();
    const bin = fileURLToPath(new URL("../bin/apidly-mcp.js", import.meta.url));
    const child = spawn(
      process.execPath,
      [bin, "--base-url", `http://127.0.0.1:${port}`],
      {
        env: { PATH: process.env.PATH, APIDLY_API_KEY: KEY },
        stdio: ["pipe", "pipe", "pipe"],
      }
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      err += d;
    });
    const send = (m) => child.stdin.write(`${JSON.stringify(m)}\n`);
    const reply = async (id) => {
      for (let i = 0; i < 200; i++) {
        const line = out.split("\n").find((l) => l && JSON.parse(l).id === id);
        if (line) {
          return JSON.parse(line);
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error(`no reply to ${id}; stderr: ${err}`);
    };
    try {
      send({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18" },
      });
      expect((await reply(1)).result.serverInfo.name).toBeTruthy();
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
      send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      const names = (await reply(2)).result.tools.map((t) => t.name);
      expect(names).toContain("get_balance");
      expect(names).not.toContain("destroy_server");
      send({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "get_balance", arguments: {} },
      });
      const ok = await reply(3);
      expect(ok.result.isError).toBeUndefined();
      expect(JSON.parse(ok.result.content[0].text).balance.balanceUsd).toBe(
        "12.50"
      );
      send({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "get_server", arguments: { serverId: "ins_x" } },
      });
      const bad = await reply(4);
      expect(bad.result.isError).toBe(true);
      expect(bad.result.content[0].text).toContain(
        "HTTP 404, not_found, request req_stub"
      );
      child.stdin.end();
      const code = await new Promise((r) => child.on("close", r));
      expect(code).toBe(0);
      // stdout is only JSON-RPC lines; the key went to the API and nowhere else.
      for (const l of out.split("\n").filter(Boolean)) {
        expect(JSON.parse(l).jsonrpc).toBe("2.0");
      }
      expect(out + err).not.toContain(KEY);
      expect(seen.every((s) => s.auth === `Bearer ${KEY}`)).toBe(true);
    } finally {
      child.kill();
      http.close();
    }
  }, 20_000);
});

describe("protocol revision 2026-07-28 (stateless) next to the handshake revisions", () => {
  const META = "io.modelcontextprotocol/protocolVersion";
  const mk = () =>
    createServer({
      name: "n",
      version: "9",
      instructions: "hi",
      redact: (t) => t.split("SECRETKEY99").join("[api key]"),
      tools: [
        {
          name: "t",
          description: "A tool for the test.",
          inputSchema: { type: "object", properties: {} },
          annotations: {},
          run: async () => `${"x".repeat(MAX_RESULT_CHARS - 5)}SECRETKEY99`,
        },
      ],
    });

  it("answers server/discover with versions, capabilities, identity and cache hints", async () => {
    const r = await mk().handle({
      jsonrpc: "2.0",
      id: 1,
      method: "server/discover",
      params: { _meta: { [META]: "2026-07-28" } },
    });
    expect(r.result.resultType).toBe("complete");
    expect(r.result.supportedVersions).toContain("2026-07-28");
    expect(r.result.supportedVersions).toContain("2025-11-25");
    expect(r.result.capabilities.tools).toEqual({});
    expect(r.result._meta["io.modelcontextprotocol/serverInfo"]).toEqual({
      name: "n",
      version: "9",
    });
    expect(r.result.ttlMs).toBeGreaterThanOrEqual(0);
    expect(r.result.cacheScope).toBe("private");
    const bare = await mk().handle({
      jsonrpc: "2.0",
      id: 2,
      method: "server/discover",
    });
    expect(bare.result.resultType).toBe("complete");
  });

  it("serves tools/list and tools/call without initialize, with resultType", async () => {
    const s = mk();
    const params = { _meta: { [META]: "2026-07-28" } };
    const l = await s.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params,
    });
    expect(l.result.resultType).toBe("complete");
    expect(l.result.ttlMs).toBeGreaterThanOrEqual(0);
    expect(l.result.tools.map((t) => t.name)).toEqual(["t"]);
    const c = await s.handle({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { ...params, name: "t", arguments: {} },
    });
    expect(c.result.resultType).toBe("complete");
    const old = await s.handle({ jsonrpc: "2.0", id: 3, method: "tools/list" });
    expect(old.result.resultType).toBeUndefined();
  });

  it("refuses an unknown version with UnsupportedProtocolVersion listing the supported ones", async () => {
    const r = await mk().handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: { _meta: { [META]: "1900-01-01" } },
    });
    expect(r.error.code).toBe(-32_022);
    expect(r.error.data.requested).toBe("1900-01-01");
    expect(r.error.data.supported).toContain("2026-07-28");
  });

  it("answers an initialize that asks for the stateless revision with the newest handshake revision", async () => {
    const r = await mk().handle({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2026-07-28" },
    });
    expect(r.result.protocolVersion).toBe("2025-11-25");
  });

  it("rejects a tools/list cursor, since the list is one page", async () => {
    const r = await mk().handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: { cursor: "abc" },
    });
    expect(r.error.code).toBe(-32_602);
  });

  it("redacts a secret that straddles the truncation point", async () => {
    const r = await mk().handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "t", arguments: {} },
    });
    expect(r.result.content[0].text).not.toContain("SECRET");
  });
});
