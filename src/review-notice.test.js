import { describe, expect, it } from "vitest";
import { REVIEW_NOTICE, withReview } from "./tools.js";

describe("a launch that waits for review", () => {
  it("adds the review words and docs link when the API sent none", () => {
    const r = withReview({
      deployment: { id: "dep_1", status: "pending_approval" },
      server: null,
    });
    expect(r.review).toEqual(REVIEW_NOTICE);
    expect(r.review.message).toContain("up to one business day");
    expect(r.review.docs).toBe(
      "https://apidly.com/docs/why-was-my-request-reviewed"
    );
  });

  it("keeps the API's own review and leaves other answers alone", () => {
    const own = { message: "m", docs: "d" };
    expect(
      withReview({ deployment: { status: "pending_approval" }, review: own })
        .review
    ).toBe(own);
    const running = { deployment: { status: "provisioning" }, server: {} };
    expect(withReview(running)).toBe(running);
  });

  it("never says why a request is reviewed", () => {
    expect(REVIEW_NOTICE.message).not.toMatch(/fraud|risk|abuse|score/i);
  });
});
