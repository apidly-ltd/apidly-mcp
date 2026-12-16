import { describe, expect, it } from "vitest";
import {
  hostingTier,
  readHostingAliases,
  variantHostingTier,
} from "./hosting.js";
import { validate } from "./protocol.js";
import { buildTools } from "./tools.js";

describe("hosting tiers (old names are deprecated aliases)", () => {
  it("reads the old names as their tier", () => {
    expect(hostingTier("datacenter")).toBe("enhanced");
    expect(hostingTier("Independent")).toBe("standard");
    expect(hostingTier("standard")).toBe("standard");
    expect(hostingTier("any")).toBe("any");
    expect(variantHostingTier(1)).toBe("enhanced");
    expect(variantHostingTier(0)).toBe("standard");
  });

  it("maps arguments before the schema check, and the schemas list only the tiers", () => {
    const args = {
      hosting: "independent",
      constraints: { hosting: "datacenter" },
    };
    readHostingAliases(args);
    expect(args).toEqual({
      hosting: "standard",
      constraints: { hosting: "enhanced" },
    });
    const tools = buildTools(/** @type {any} */ ({}));
    const text = JSON.stringify(tools.map((t) => t.inputSchema));
    expect(text).not.toMatch(/datacenter|independent/);
    const plans = tools.find((t) => t.name === "list_plans");
    expect(validate(plans?.inputSchema, { hosting: "enhanced" })).toEqual([]);
    expect(validate(plans?.inputSchema, { hosting: "colo" }).join()).toContain(
      "enhanced, standard, any"
    );
  });
});
