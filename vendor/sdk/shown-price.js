/**
 * The body of a dry run of a copy: with a price no server costs. An API version that does not know the dry run of a copy
 * ignores `?dryRun=1` and would start, and charge, a real server; it also refuses a field it does not know, so it answers
 * 400 instead. The versions that know the dry run know this field, and a price is never above it.
 * @param {Record<string, any> | undefined} body
 * @returns {Record<string, any>}
 */
export const dryRunBody = (body) => ({
  shownHourlyMicros: "999999999999999",
  ...body,
});

/**
 * The price of an estimate as request fields: pass them to the launch and it is refused (`price_changed`, with both prices
 * in `details`) instead of started when it costs more by then.
 * @param {import("./types.js").ServerQuote} quote the `quote` of `servers.estimate`, `estimateClone` or `estimateLaunchAgain`
 * @returns {import("./types.js").ShownPrice}
 */
export function shownPrice(quote) {
  return {
    shownHourlyMicros: quote.totalHourlyMicros,
    shownMaxHourlyMicros: quote.consentHourlyMicros ?? quote.totalHourlyMicros,
    shownStorageHourlyMicros: quote.storageHourlyMicros,
    ...(quote.transferPriceMicrosPerGb
      ? { shownTransferMicrosPerGb: quote.transferPriceMicrosPerGb }
      : {}),
  };
}
