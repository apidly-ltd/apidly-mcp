import { equalBytes, fromHex, hmacSha256, toBytes } from "./hmac.js";

/**
 * Check the `Apidly-Signature` header of a webhook delivery.
 *
 * The signature is HMAC-SHA256 (hex) of `<t>.<raw body>` keyed by the signing secret. Pass the RAW body exactly as
 * received, before any JSON parsing. While a rotated secret is still valid the header carries two `v1` values;
 * either one may match.
 *
 * @param {string | Uint8Array} rawBody
 * @param {string} header value of the `Apidly-Signature` header, `t=<unix seconds>,v1=<hex>`
 * @param {string} secret the endpoint's signing secret
 * @param {number} [toleranceSec] reject deliveries older (or newer) than this many seconds; default 300
 * @param {number} [nowSec] current Unix time in seconds (for tests)
 * @returns {boolean}
 */
export function verifyWebhook(
  rawBody,
  header,
  secret,
  toleranceSec = 300,
  nowSec = Date.now() / 1000
) {
  if (typeof header !== "string" || !secret) {
    return false;
  }
  const parts = header.split(",").map((p) => p.trim());
  const t = parts.find((p) => p.startsWith("t="))?.slice(2);
  if (!(t && /^\d+$/.test(t))) {
    return false;
  }
  // Fail closed: `!(diff <= tol)` rejects when the caller passed a NaN tolerance (e.g. Number("") from an unset env),
  // where `diff > tol` would be false and silently accept any timestamp, defeating replay protection.
  if (!(Math.abs(nowSec - Number(t)) <= toleranceSec)) {
    return false;
  }
  const prefix = toBytes(`${t}.`);
  const body = toBytes(rawBody);
  const signed = new Uint8Array(prefix.length + body.length);
  signed.set(prefix);
  signed.set(body, prefix.length);
  const expected = hmacSha256(secret, signed);
  return parts
    .filter((p) => p.startsWith("v1="))
    .some((p) => {
      const got = fromHex(p.slice(3));
      return got !== null && equalBytes(got, expected);
    });
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * Lenient base64 decoder (skips characters outside the alphabet, stops at `=`), like the server's Node base64 decoding,
 * without needing a Node module or `atob`. The URL-safe alphabet is accepted too (`-`→`+`, `_`→`/`): the server's Node
 * base64 decoding of the signing secret accepts both alphabets, and some legacy secrets use the URL-safe one.
 * @param {string} text
 */
function fromBase64(text) {
  /** @type {number[]} */
  const out = [];
  let acc = 0;
  let bits = 0;
  for (const ch of text) {
    if (ch === "=") {
      break;
    }
    const c = ch === "-" ? "+" : ch === "_" ? "/" : ch;
    const v = B64.indexOf(c);
    if (v < 0) {
      continue;
    }
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
      acc &= (1 << bits) - 1;
    }
  }
  return new Uint8Array(out);
}

/**
 * Check the Standard Webhooks headers (`webhook-id`, `webhook-timestamp`, `webhook-signature`) of a delivery.
 *
 * The signature is base64 HMAC-SHA256 of `<id>.<timestamp>.<raw body>`, keyed by the base64-decoded part of the signing
 * secret after `whsec_`. `signature` holds space-separated `v1,<base64>` values (two while a secret rotates); any one
 * may match. Compares in constant time and rejects timestamps further than `toleranceSeconds` (default 300) from now.
 *
 * @param {{ rawBody: string | Uint8Array, webhookId: string, timestamp: string | number, signature: string, secret: string, toleranceSeconds?: number, nowSeconds?: number }} input
 * @returns {boolean}
 */
export function verifyStandardWebhook({
  rawBody,
  webhookId,
  timestamp,
  signature,
  secret,
  toleranceSeconds = 300,
  nowSeconds = Date.now() / 1000,
}) {
  if (
    typeof webhookId !== "string" ||
    typeof signature !== "string" ||
    typeof secret !== "string" ||
    !(webhookId && secret)
  ) {
    return false;
  }
  const t = String(timestamp);
  if (!(/^\d+$/.test(t) && Number.isSafeInteger(Number(t)))) {
    return false;
  }
  // Fail closed on a NaN tolerance (see verifyWebhook): `diff > tol` would be false and accept any timestamp.
  if (!(Math.abs(nowSeconds - Number(t)) <= toleranceSeconds)) {
    return false;
  }
  const decoded = fromBase64(
    secret.startsWith("whsec_") ? secret.slice(6) : ""
  );
  const key = decoded.length > 0 ? decoded : toBytes(secret);
  const prefix = toBytes(`${webhookId}.${t}.`);
  const body = toBytes(rawBody);
  const signed = new Uint8Array(prefix.length + body.length);
  signed.set(prefix);
  signed.set(body, prefix.length);
  const expected = hmacSha256(key, signed);
  return signature
    .split(" ")
    .filter((p) => p.startsWith("v1,"))
    .some((p) => equalBytes(fromBase64(p.slice(3)), expected));
}

/**
 * Verify a webhook request from its raw body and headers. Uses the Standard Webhooks headers when `webhook-signature`
 * is present, otherwise the legacy `Apidly-Signature` header (see `verifyWebhook`).
 *
 * @param {string | Uint8Array} rawBody
 * @param {Headers | Record<string, string | string[] | undefined>} headers `Headers` or a plain object; names are case-insensitive
 * @param {string} secret
 * @param {{ toleranceSeconds?: number, nowSeconds?: number }} [opts]
 * @returns {boolean}
 */
export function verifyWebhookRequest(rawBody, headers, secret, opts = {}) {
  /** @param {string} name @returns {string | undefined} */
  const get = (name) => {
    if (!headers) {
      return;
    }
    if (typeof (/** @type {Headers} */ (headers).get) === "function") {
      return /** @type {Headers} */ (headers).get(name) ?? undefined;
    }
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === name) {
        return Array.isArray(v) ? v.join(" ") : v;
      }
    }
    return;
  };
  const { toleranceSeconds = 300, nowSeconds = Date.now() / 1000 } = opts;
  const signature = get("webhook-signature");
  if (signature !== undefined) {
    return verifyStandardWebhook({
      rawBody,
      webhookId: get("webhook-id") ?? "",
      timestamp: get("webhook-timestamp") ?? "",
      signature,
      secret,
      toleranceSeconds,
      nowSeconds,
    });
  }
  return verifyWebhook(
    rawBody,
    get("apidly-signature") ?? "",
    secret,
    toleranceSeconds,
    nowSeconds
  );
}
