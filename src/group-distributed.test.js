// @ts-nocheck
// get_group_distributed_env: read-only, one call to GET /groups/{id}, optional rank filter.
import { describe, expect, it } from "vitest";
import { loadSdk } from "./sdk.js";
import { buildTools } from "./tools.js";

const distributed = {
  common: { WORLD_SIZE: "2" },
  ready: true,
  note: null,
  nodes: [0, 1].map((rank) => ({
    id: `s${rank}`,
    label: "n",
    status: "running",
    host: "h",
    rank,
    env: { NODE_RANK: String(rank) },
  })),
};

describe("get_group_distributed_env", () => {
  it("is read-only and filters by rank", async () => {
    const { Apidly } = await loadSdk();
    const calls = [];
    const client = new Apidly({
      apiKey: "apidly_test_key",
      baseUrl: "https://api.test",
      maxRetries: 0,
      fetch: async (url, init) => {
        calls.push(`${init?.method ?? "GET"} ${new URL(String(url)).pathname}`);
        return new Response(
          JSON.stringify({ group: { id: "g1" }, distributed }),
          { status: 200 }
        );
      },
    });
    const tools = buildTools(client, { allowWrites: false });
    const t = tools.find((x) => x.name === "get_group_distributed_env");
    expect(t.write).toBe(false);
    const r = await t.run({ groupId: "g1", node: 1 });
    expect(JSON.stringify(r)).toContain('"rank":1');
    expect(JSON.stringify(r)).not.toContain('"rank":0');
    expect(calls).toEqual(["GET /api/v1/groups/g1"]);
  });
});
