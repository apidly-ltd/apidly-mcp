/*
 * The infrastructure tiers are `enhanced` and `standard`. The names the API used before 0.1.51-web.11 (`datacenter`,
 * `independent`) are still read as deprecated aliases, so a client or a stored template that sends them keeps working.
 */

const ALIASES = /** @type {Record<string, string>} */ ({
  datacenter: "enhanced",
  independent: "standard",
});

/**
 * A hosting value with an old name read as its tier; any other value comes back unchanged.
 * @param {unknown} v
 */
export function hostingTier(v) {
  return typeof v === "string" && Object.hasOwn(ALIASES, v.toLowerCase())
    ? ALIASES[v.toLowerCase()]
    : v;
}

/** The tier of a plan variant's hosting flag (`[region, hosting, micros, machines]`: 1 enhanced, 0 standard). @param {unknown} flag */
export const variantHostingTier = (flag) =>
  Number(flag) === 1 ? "enhanced" : "standard";

/**
 * Tool arguments with an old hosting name (`hosting`, `constraints.hosting`) read as its tier, before they are checked
 * against the tool's schema. Changes `args` in place.
 * @param {any} args
 */
export function readHostingAliases(args) {
  if (!args || typeof args !== "object") {
    return;
  }
  if (typeof args.hosting === "string") {
    args.hosting = hostingTier(args.hosting);
  }
  const c = args.constraints;
  if (c && typeof c === "object" && typeof c.hosting === "string") {
    c.hosting = hostingTier(c.hosting);
  }
}
