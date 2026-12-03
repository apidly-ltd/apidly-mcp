// @ts-nocheck
import { describe, expect, it, vi } from "vitest";
import { createServer } from "./protocol.js";
import { loadSdk } from "./sdk.js";
import { buildTools, formatError } from "./tools.js";

// list_plans takes the plan filters of the newer launch requirements (CPU family, disk and PCIe speed, fixed address)
// under the same names as deploy_server's `constraints`, so a plan it lists can be launched with them.
async function setup() {
  const { Apidly } = await loadSdk();
  const urls = [];
  const fetch = vi.fn(async (url) => {
    urls.push(new URL(String(url)));
    return new Response(JSON.stringify({ plans: [], nextCursor: null }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  const client = new Apidly({
    apiKey: "apidly_test_key",
    baseUrl: "https://api.test",
    fetch,
    maxRetries: 0,
  });
  const tools = buildTools(client, {});
  const server = createServer({ name: "t", version: "1", tools, formatError });
  const call = (name, args) =>
    server.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    });
  return { tools, call, urls };
}

describe("list_plans hardware filters", () => {
  it("declares them with the deploy_server constraint names and ranges", async () => {
    const { tools } = await setup();
    const props = tools.find((t) => t.name === "list_plans").inputSchema
      .properties;
    const deploy = tools.find((t) => t.name === "deploy_server").inputSchema
      .properties.constraints.properties;
    expect(props.cpuFamily.enum).toEqual(deploy.cpuFamily.enum);
    expect(props.minDiskBandwidthMBps.type).toBe("integer");
    expect(props.minPcieBandwidthGBps.type).toBe("number");
    expect(props.staticIp.type).toBe("boolean");
    for (const k of [
      "cpuFamily",
      "minDiskBandwidthMBps",
      "minPcieBandwidthGBps",
      "staticIp",
    ]) {
      expect(props[k].description.length).toBeGreaterThan(10);
    }
  });

  it("sends them to GET /plans", async () => {
    const { call, urls } = await setup();
    const res = await call("list_plans", {
      cpuFamily: "amd-epyc",
      minDiskBandwidthMBps: 2000,
      minPcieBandwidthGBps: 12.5,
      staticIp: true,
    });
    expect(res.result.isError).not.toBe(true);
    const q = Object.fromEntries(urls[0].searchParams);
    expect(q).toMatchObject({
      cpuFamily: "amd-epyc",
      minDiskBandwidthMBps: "2000",
      minPcieBandwidthGBps: "12.5",
      staticIp: "true",
    });
  });

  it("sends the network, CUDA, direct-port and reliability filters", async () => {
    const { call, urls, tools } = await setup();
    const props = tools.find((t) => t.name === "list_plans").inputSchema
      .properties;
    expect(props.reliability.enum).toEqual(["high"]);
    expect(props.directPorts.type).toBe("boolean");
    const res = await call("list_plans", {
      minDownMbps: 500,
      minUpMbps: 200,
      minCudaMajor: 12,
      directPorts: true,
      reliability: "high",
      maxInterruptiblePriceUsd: 0.3,
    });
    expect(res.result.isError).not.toBe(true);
    expect(Object.fromEntries(urls[0].searchParams)).toMatchObject({
      minDownMbps: "500",
      minUpMbps: "200",
      minCudaMajor: "12",
      directPorts: "true",
      reliability: "high",
      maxInterruptiblePriceUsd: "0.3",
    });
  });

  it("refuses a CPU family outside the list before calling the API", async () => {
    const { call, urls } = await setup();
    const res = await call("list_plans", { cpuFamily: "arm" });
    expect(JSON.stringify(res)).toMatch(/cpuFamily/);
    expect(urls).toHaveLength(0);
  });
});
