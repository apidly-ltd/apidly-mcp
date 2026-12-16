// @ts-nocheck
// get_spend_status: an agent reads the room it has left (key limit, budget, balance, session cap) before it acts.
import { describe, expect, it, vi } from "vitest";
import { createServer } from "./protocol.js";
import { loadSdk } from "./sdk.js";
import { buildTools, formatError } from "./tools.js";

const KEY = "apidly_test_key_spend_never_echo";

function mockFetch(routes) {
  const calls = [];
  const fn = vi.fn(async (url, init) => {
    const u = new URL(String(url));
    const method = init?.method ?? "GET";
    calls.push(`${method} ${u.pathname}`);
    const hit = routes[`${method} ${u.pathname}`];
    const [status, body] =
      hit === undefined
        ? [404, { error: { code: "not_found", message: "no such route" } }]
        : Array.isArray(hit)
          ? hit
          : [200, hit];
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", "x-request-id": "req_t" },
    });
  });
  return { fn, calls };
}

async function setup(routes, options = { allowWrites: false }) {
  const { Apidly } = await loadSdk();
  const f = mockFetch(routes);
  const client = new Apidly({
    apiKey: KEY,
    baseUrl: "https://api.test",
    fetch: f.fn,
    maxRetries: 0,
  });
  const tools = buildTools(client, options);
  const server = createServer({ name: "t", version: "1", tools, formatError });
  const call = async () => {
    const res = await server.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "get_spend_status", arguments: {} },
    });
    const t = res.result.content[0].text;
    const m = /<untrusted-data>\n([\s\S]*)\n<\/untrusted-data>$/.exec(t);
    return { res, t, d: JSON.parse(m ? m[1] : t) };
  };
  return { f, tools, call };
}

const me = (key) => ({
  org: { id: "org_1", name: "Acme" },
  key: {
    id: "key_1",
    name: "agent",
    prefix: "apidly_ab",
    scope: "full",
    permissions: ["servers.create", "billing.view", "api_keys.manage"],
    expiresAt: null,
    ...key,
  },
  balance: {
    balanceMicros: "42000000",
    monthToDateMicros: "7500000",
    runwayHours: 30,
  },
});
const budget = {
  status: {
    month: "2026-12",
    level: "ok",
    percent: 25,
    hardStop: true,
    spentMicros: "25000000",
    budgetMicros: "100000000",
  },
};

describe("get_spend_status", () => {
  it("is read-only and offered without --allow-writes", async () => {
    const { tools } = await setup({});
    const t = tools.find((x) => x.name === "get_spend_status");
    expect(t).toBeDefined();
    expect(t.write).toBe(false);
    expect(t.annotations.readOnlyHint).toBe(true);
    expect(t.inputSchema.properties.confirm).toBeUndefined();
  });

  it("returns the key's limit and use, the budget, the balance and the session cap", async () => {
    const { call, f } = await setup(
      {
        "GET /api/v1/me": me(),
        "GET /api/v1/api-keys": {
          keys: [
            { id: "key_0", monthlyLimitMicros: null, monthToDateMicros: "0" },
            {
              id: "key_1",
              monthlyLimitMicros: "20000000",
              monthToDateMicros: "5250000",
            },
          ],
        },
        "GET /api/v1/budget/status": budget,
      },
      { allowWrites: false, maxHourlyUsd: 1.5 }
    );
    const { d, t } = await call();
    expect(d.key.scope).toBe("full");
    expect(d.key.monthlyLimit).toMatchObject({
      known: true,
      limitUsd: "$20.00",
      usedUsd: "$5.25",
      leftUsd: "$14.75",
      reached: false,
    });
    expect(d.organization.monthlyBudget).toMatchObject({
      known: true,
      limitUsd: "$100.00",
      usedUsd: "$25.00",
      leftUsd: "$75.00",
      stopsServersAtBudget: true,
      level: "ok",
    });
    expect(d.organization.balanceUsd).toBe("$42.00");
    expect(d.session).toEqual({
      maxHourlyUsd: 1.5,
      maxLaunches: null,
      launchesLeft: null,
      writesAllowed: false,
    });
    expect(d.note).toContain(
      "once a limit is reached, new launches are refused"
    );
    expect(t).not.toContain(KEY);
    // Reads only: no write method was sent.
    expect(f.calls.every((c) => c.startsWith("GET "))).toBe(true);
  });

  it("reads the key's and the member's own limits from GET /me, even for a servers key", async () => {
    const { call, f } = await setup({
      "GET /api/v1/me": {
        ...me({
          scope: "servers",
          permissions: ["servers.create"],
          monthlyLimitMicros: "10000000",
          monthToDateMicros: "4000000",
        }),
        member: { monthlyLimitMicros: null, monthToDateMicros: "9000000" },
      },
      "GET /api/v1/budget/status": budget,
    });
    const { d } = await call();
    expect(d.key.monthlyLimit).toMatchObject({
      known: true,
      limitUsd: "$10.00",
      usedUsd: "$4.00",
      leftUsd: "$6.00",
    });
    expect(d.member.monthlyLimit).toMatchObject({
      known: true,
      limitUsd: null,
      usedUsd: "$9.00",
      leftUsd: null,
    });
    expect(f.calls).not.toContain("GET /api/v1/api-keys");
  });

  it("says unknown, not unlimited, when the key may not read a limit", async () => {
    const { call, f } = await setup({
      "GET /api/v1/me": me({
        scope: "servers",
        permissions: ["servers.create"],
      }),
      "GET /api/v1/budget/status": [
        403,
        { error: { code: "forbidden", message: "needs billing.view" } },
      ],
    });
    const { d } = await call();
    expect(d.key.monthlyLimit.known).toBe(false);
    expect(d.key.monthlyLimit.reason).toContain("api_keys.manage");
    expect(d.organization.monthlyBudget).toEqual({
      known: false,
      reason: "this key may not read it",
    });
    expect(d.session.maxHourlyUsd).toBeNull();
    expect(f.calls).not.toContain("GET /api/v1/api-keys");
  });

  it("reports no budget and a reached key limit as such", async () => {
    const { call } = await setup({
      "GET /api/v1/me": me(),
      "GET /api/v1/api-keys": {
        keys: [
          {
            id: "key_1",
            monthlyLimitMicros: "1000000",
            monthToDateMicros: "1200000",
          },
        ],
      },
      "GET /api/v1/budget/status": {
        status: { ...budget.status, level: "none", budgetMicros: null },
      },
    });
    const { d } = await call();
    expect(d.key.monthlyLimit).toMatchObject({
      leftUsd: "$0.00",
      reached: true,
    });
    expect(d.organization.monthlyBudget).toMatchObject({
      limitUsd: null,
      leftUsd: null,
    });
  });

  it("answers for a per-server token without reading limits", async () => {
    const { call, f } = await setup({
      "GET /api/v1/me": {
        org: { id: "org_1", name: "Acme" },
        key: { kind: "server", id: "k", prefix: "apidly_sv" },
        server: { id: "srv_1", label: "a", status: "running" },
      },
    });
    const { d } = await call();
    expect(d.key.kind).toBe("server");
    expect(f.calls).toEqual(["GET /api/v1/me"]);
  });
});
