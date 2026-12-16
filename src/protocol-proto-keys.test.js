import { describe, expect, it } from "vitest";
import { validate } from "./protocol.js";

describe("validate: inherited keys are not schema properties", () => {
  const schema = {
    type: "object",
    properties: { name: { type: "string" } },
    additionalProperties: false,
  };

  it("rejects constructor, toString and __proto__ as unknown arguments", () => {
    for (const key of ["constructor", "toString", "hasOwnProperty"]) {
      const problems = validate(schema, { [key]: "x" });
      expect(problems.join("\n")).toContain("is not a known argument");
    }
    const viaJson = JSON.parse('{"__proto__": {"a": 1}}');
    expect(validate(schema, viaJson).join("\n")).toContain(
      "is not a known argument"
    );
  });

  it("still validates an own property", () => {
    expect(validate(schema, { name: "ok" })).toEqual([]);
    expect(validate(schema, { name: 3 }).length).toBeGreaterThan(0);
  });
});
