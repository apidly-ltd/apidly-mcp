/**
 * One read of the room an API key has left to spend, the same shape as the MCP tool `get_spend_status`: this key's
 * monthly limit and use, the member's, the organization's monthly budget and the wallet balance. Amounts come twice:
 * `...Usd` as a number and `...Micros` as the API's string (millionths of a US dollar). `leftUsd` is null when there
 * is no limit. Nothing here can change a limit.
 */

/**
 * @typedef {object} SpendLimit
 * @property {true} known
 * @property {number | null} limitUsd null when there is no limit
 * @property {string | null} limitMicros
 * @property {number} usedUsd this month's use
 * @property {string} usedMicros
 * @property {number | null} leftUsd room left (0 once reached), null when there is no limit
 * @property {string | null} leftMicros
 * @property {boolean | null} reached null when there is no limit
 */
/**
 * @typedef {object} SpendUnknown
 * @property {false} known
 * @property {string} reason why this part could not be read (not "no limit")
 */
/**
 * @typedef {SpendLimit & { month: string | null, level: string | null, percent: number | null, stopsServersAtBudget: boolean }} SpendBudget
 */
/**
 * @typedef {object} SpendStatus
 * @property {{ id: string | null, name: string | null, prefix: string | null, scope: string | null, permissions: string[], expiresAt: string | null, monthlyLimit: SpendLimit | SpendUnknown }} key
 * @property {{ monthlyLimit: SpendLimit | SpendUnknown }} member
 * @property {{ balanceUsd: number | null, balanceMicros: string | null, monthToDateUsd: number | null, monthToDateMicros: string | null, runwayHours: number | null, monthlyBudget: SpendBudget | SpendUnknown }} organization
 * @property {string} note
 */

const NOTE =
  "Limits are checked about every minute; once a limit is reached, new launches are refused.";

/** @param {unknown} micros @returns {number} */
const usd = (micros) => Number(micros) / 1_000_000;

/** @param {unknown} v @returns {bigint} */
const big = (v) => {
  try {
    return BigInt(/** @type {string} */ (v ?? 0));
  } catch {
    // A value that is not a whole number counts as zero: the read still answers.
    return 0n;
  }
};

/**
 * @param {unknown} limit @param {unknown} used @returns {SpendLimit}
 */
export function spendLimit(limit, used) {
  const u = big(used);
  if (limit === null || limit === undefined) {
    return {
      known: true,
      limitUsd: null,
      limitMicros: null,
      usedUsd: usd(u),
      usedMicros: u.toString(),
      leftUsd: null,
      leftMicros: null,
      reached: null,
    };
  }
  const l = big(limit);
  const left = l > u ? l - u : 0n;
  return {
    known: true,
    limitUsd: usd(l),
    limitMicros: l.toString(),
    usedUsd: usd(u),
    usedMicros: u.toString(),
    leftUsd: usd(left),
    leftMicros: left.toString(),
    reached: u >= l,
  };
}

/**
 * Reads GET /me and GET /budget/status. A part this key may not read (403) or that is switched off is
 * `{ known: false, reason }`, never shown as "no limit".
 * @param {{ me: (o?: any) => Promise<any>, budget: { status: (o?: any) => Promise<any> } }} client
 * @param {any} [options] request options (`signal`, `timeoutMs`, ...)
 * @returns {Promise<SpendStatus>}
 */
export async function getSpendStatus(client, options) {
  const me = await client.me(options);
  const k = me?.key ?? {};
  /** @type {SpendLimit | SpendUnknown} */
  let keyLimit = {
    known: false,
    reason:
      "the API did not report this key's limit (spending limits may be off)",
  };
  /** @type {SpendLimit | SpendUnknown} */
  let memberLimit = {
    known: false,
    reason:
      "the API did not report the member's limit (spending limits may be off)",
  };
  if ("monthlyLimitMicros" in k) {
    keyLimit = spendLimit(k.monthlyLimitMicros, k.monthToDateMicros);
    if (me?.member) {
      memberLimit = spendLimit(
        me.member.monthlyLimitMicros,
        me.member.monthToDateMicros
      );
    }
  }
  /** @type {SpendBudget | SpendUnknown} */
  let monthlyBudget;
  try {
    const s = (await client.budget.status(options))?.status ?? {};
    // Only an explicit null is "no budget"; a field the answer left out is not known, never "unlimited".
    monthlyBudget =
      "budgetMicros" in s
        ? {
            ...spendLimit(s.budgetMicros, s.spentMicros),
            month: s.month ?? null,
            level: s.level ?? null,
            percent: s.percent ?? null,
            stopsServersAtBudget: Boolean(s.hardStop),
          }
        : { known: false, reason: "the API did not report the budget" };
  } catch (e) {
    const err = /** @type {any} */ (e);
    if (err?.status === 403) {
      monthlyBudget = { known: false, reason: "this key may not read it" };
    } else if (err?.code === "feature_unavailable") {
      monthlyBudget = { known: false, reason: "switched off on the platform" };
    } else {
      throw e;
    }
  }
  const b = me?.balance ?? {};
  return {
    key: {
      id: k.id ?? null,
      name: k.name ?? null,
      prefix: k.prefix ?? null,
      scope: k.scope ?? null,
      permissions: Array.isArray(k.permissions) ? k.permissions : [],
      expiresAt: k.expiresAt ?? null,
      monthlyLimit: keyLimit,
    },
    member: { monthlyLimit: memberLimit },
    organization: {
      balanceUsd:
        b.balanceMicros === undefined ? null : usd(big(b.balanceMicros)),
      balanceMicros:
        b.balanceMicros === undefined ? null : big(b.balanceMicros).toString(),
      monthToDateUsd:
        b.monthToDateMicros === undefined
          ? null
          : usd(big(b.monthToDateMicros)),
      monthToDateMicros:
        b.monthToDateMicros === undefined
          ? null
          : big(b.monthToDateMicros).toString(),
      runwayHours: b.runwayHours ?? null,
      monthlyBudget,
    },
    note: NOTE,
  };
}
