// @ts-nocheck
import { describe, expect, it, vi } from "vitest";
import { createServer } from "./protocol.js";
import { loadSdk } from "./sdk.js";
import { buildTools, formatError } from "./tools.js";

const KEY = "apidly_test_key_endpoint_reads_never_echo";

function mockFetch(routes) {
  const calls = [];

  const fn = vi.fn(async (url, init) => {
    const u = new URL(String(url));
    const call = {
      method: init?.method ?? "GET",
      url: u,
      body: init?.body ? JSON.parse(init.body) : undefined,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
    };

    calls.push(call);

    const hit = routes[`${call.method} ${u.pathname}`];
    const [status, body] =
      hit === undefined
        ? [404, { error: { code: "not_found", message: "no such route" } }]
        : Array.isArray(hit)
          ? hit
          : [200, hit];

    return new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json",
        "x-request-id": "req_endpoint_test",
      },
    });
  });

  return { fn, calls };
}

async function setup(
  routes = {},
  options = { allowWrites: true }
) {
  const { Apidly } = await loadSdk();
  const f = mockFetch(routes);

  const client = new Apidly({
    apiKey: KEY,
    baseUrl: "https://api.test",
    fetch: f.fn,
    maxRetries: 0,
  });

  const tools = buildTools(client, options);
  const server = createServer({
    name: "endpoint-read-tests",
    version: "1",
    tools,
    formatError,
  });

  const call = (name, args = {}) =>
    server.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    });

  return { f, tools, call };
}

const text = (res) => res.result.content[0].text;

const data = (res) => {
  const match = /<untrusted-data>\n([\s\S]*)\n<\/untrusted-data>$/.exec(
    text(res)
  );
  return JSON.parse(match ? match[1] : text(res));
};

describe("endpoint read tools", () => {
  it("gets endpoint health using GET and wraps the result as untrusted data", async () => {
    const health = {
      status: "degraded",
      reasons: ["worker unavailable"],
      workers: { ready: 1 },
    };

    const { f, call } = await setup({
      "GET /api/v1/endpoints/ep_test/health": { health },
    });

    const result = await call("get_endpoint_health", {
      endpointId: "ep_test",
    });

    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].method).toBe("GET");
    expect(f.calls[0].url.pathname).toBe(
      "/api/v1/endpoints/ep_test/health"
    );
    expect(f.calls[0].url.search).toBe("");

    expect(text(result)).toContain("<untrusted-data>");
    expect(data(result)).toEqual({ health });
  });

  it("gets endpoint job logs using GET and passes the tail query", async () => {
    const job = {
      available: true,
      logs: ["worker started", "job completed"],
    };

    const { f, call } = await setup({
      "GET /api/v1/endpoints/ep_test/jobs/job_test/logs": { job },
    });

    const result = await call("get_endpoint_job_logs", {
      endpointId: "ep_test",
      jobId: "job_test",
      tail: 37,
    });

    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].method).toBe("GET");
    expect(f.calls[0].url.pathname).toBe(
      "/api/v1/endpoints/ep_test/jobs/job_test/logs"
    );
    expect(f.calls[0].url.searchParams.get("tail")).toBe("37");

    expect(text(result)).toContain("<untrusted-data>");
    expect(data(result)).toEqual({ job });
  });

  it("gets endpoint presets using GET and keeps platform data trusted", async () => {
    const presets = {
      presets: [{ name: "scale_to_zero" }],
      workerHourlyMicros: "1000",
      warmWorkerHourlyMicros: "2000",
      hasGroups: false,
    };

    const { f, call } = await setup({
      "GET /api/v1/endpoints/ep_test/presets": presets,
    });

    const result = await call("get_endpoint_presets", {
      endpointId: "ep_test",
    });

    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].method).toBe("GET");
    expect(f.calls[0].url.pathname).toBe(
      "/api/v1/endpoints/ep_test/presets"
    );
    expect(f.calls[0].url.search).toBe("");

    expect(text(result)).not.toContain("<untrusted-data>");
    expect(data(result)).toEqual(presets);
  });

  it("lists endpoint releases using GET and passes the limit query", async () => {
    const releases = {
      releases: [{ version: 3, changedBy: "test-user" }],
      hasMore: false,
    };

    const { f, call } = await setup({
      "GET /api/v1/endpoints/ep_test/releases": releases,
    });

    const result = await call("list_endpoint_releases", {
      endpointId: "ep_test",
      limit: 7,
    });

    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].method).toBe("GET");
    expect(f.calls[0].url.pathname).toBe(
      "/api/v1/endpoints/ep_test/releases"
    );
    expect(f.calls[0].url.searchParams.get("limit")).toBe("7");

    expect(text(result)).toContain("<untrusted-data>");
    expect(data(result)).toEqual(releases);
  });

  it.each([
    ["get_endpoint_health", { endpointId: ".." }],
    ["get_endpoint_job_logs", { endpointId: "..", jobId: "job_test" }],
    ["get_endpoint_presets", { endpointId: ".." }],
    ["list_endpoint_releases", { endpointId: ".." }],
  ])(
    "refuses an invalid endpoint ID for %s before making an API request",
    async (name, args) => {
      const { f, tools } = await setup();

      const tool = tools.find((item) => item.name === name);
      expect(tool).toBeDefined();

      await expect(tool.run(args)).rejects.toThrow(/endpointId/);
      expect(f.fn).not.toHaveBeenCalled();
    }
  );

  it("refuses an invalid job ID before making an API request", async () => {
    const { f, tools } = await setup();

    const tool = tools.find(
      (item) => item.name === "get_endpoint_job_logs"
    );

    await expect(
      tool.run({ endpointId: "ep_test", jobId: "../" })
    ).rejects.toThrow(/jobId/);

    expect(f.fn).not.toHaveBeenCalled();
  });

  it("keeps all four endpoint read tools available in read-only mode", async () => {
    const { tools } = await setup({}, { readOnly: true });

    const byName = Object.fromEntries(
      tools.map((tool) => [tool.name, tool])
    );

    for (const name of [
      "get_endpoint_health",
      "get_endpoint_job_logs",
      "get_endpoint_presets",
      "list_endpoint_releases",
    ]) {
      expect(byName[name], name).toBeDefined();
      expect(byName[name].write, name).toBe(false);
      expect(byName[name].annotations.readOnlyHint, name).toBe(true);
    }
  });
});
