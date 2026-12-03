/** Base class of everything this package throws. */
export class ApidlyError extends Error {
  /** @param {string} message @param {{ cause?: unknown }} [opts] */
  constructor(message, opts) {
    super(message, opts);
    this.name = new.target.name;
  }
}

/** The request never produced an HTTP answer (network down, timeout, DNS). */
export class ConnectionError extends ApidlyError {}

/** The API answered with an error status. `code` is the stable machine code; branch on it, not on `message`. */
export class ApiError extends ApidlyError {
  /**
   * @param {{ status: number, code: string, message: string, requestId?: string | null, retryAfter?: number | null, fields?: { path: string, message: string }[] | null, docsUrl?: string | null, alternatives?: import("./types.js").Alternative[] | null, details?: Record<string, unknown> | null, body?: unknown }} p
   */
  constructor(p) {
    super(p.message);
    this.status = p.status;
    this.code = p.code;
    this.requestId = p.requestId ?? null;
    /** One entry per invalid field (`path` is dotted, e.g. `env.HF_TOKEN`) on validation errors, else `null`. */
    this.fields = p.fields ?? null;
    /** Where this error code is explained, when the API sent it. */
    this.docsUrl = p.docsUrl ?? null;
    /** Seconds from the `retry-after` header, when present. */
    this.retryAfter = p.retryAfter ?? null;
    /** 409 `plan_unavailable` from `servers.create`: in-stock plans like the one asked for, cheapest first; else `null`. */
    this.alternatives = p.alternatives ?? null;
    /** Every other member of the error object, for example `unmet` (the requirements a plan cannot meet) on 409 `constraint_unavailable`; else `null`. */
    this.details = p.details ?? null;
    this.body = p.body ?? null;
  }
}
/** 400, and 422 `idempotency_key_reused`. */
export class ValidationError extends ApiError {}
/** 401: missing, malformed, unknown, revoked or expired key. */
export class AuthenticationError extends ApiError {}
/** 402: `insufficient_balance`, or `owner_debt_elsewhere` (the organization's owner has an unpaid balance on another organization they own). */
export class InsufficientBalanceError extends ApiError {}
/** 403: `forbidden`, `insufficient_scope`, `org_suspended`, `key_limit_reached` (a key's monthly limit, which covers volumes as well as servers) or `member_limit_reached` (a team member's monthly limit; it covers servers, reserved terms, sub-accounts, endpoints and volumes). */
export class PermissionError extends ApiError {}
/** 404. */
export class NotFoundError extends ApiError {}
/** 409: the current state does not allow it (`ownership_debt`: ownership cannot move while the organization owes money; add credit first; `price_changed`: the price is above the one you sent, `details.shownPrice` and `details.currentPrice` hold both, and nothing was created or charged). */
export class ConflictError extends ApiError {}
/** 429. See `retryAfter`. */
export class RateLimitError extends ApiError {}
/** 5xx (`no_capacity` is a 503: no machine has room right now; `servers.create`, `start`, `restart` and `redeploy` can answer it, so try again later). */
export class ServerError extends ApiError {}

/**
 * A function call did not return a value: the function raised on the worker (`type`, `message` and the worker's
 * `traceback`), or the platform ended the call (`type` is `CallFailed` and `code` says why, for example `no_worker`).
 */
export class FunctionError extends ApidlyError {
  /** @param {{ type: string, message: string, traceback?: string, code?: string, callId?: string }} p */
  constructor(p) {
    super(p.message ? `${p.type}: ${p.message}` : p.type);
    this.type = p.type;
    this.detail = p.message;
    this.traceback = p.traceback ?? "";
    this.code = p.code ?? null;
    this.callId = p.callId ?? null;
  }
}

/**
 * Deprecated error codes an older API may still send, mapped to the current code. `code` on a thrown error is always the
 * current one, so code that branches on `rental_ended` also handles an answer that said `contract_expired`.
 * @type {Readonly<Record<string, string>>}
 */
export const LEGACY_ERROR_CODES = Object.freeze({
  contract_expired: "rental_ended",
});

/** @param {string} code */
function currentCode(code) {
  return Object.hasOwn(LEGACY_ERROR_CODES, code)
    ? /** @type {string} */ (LEGACY_ERROR_CODES[code])
    : code;
}

/** @param {number} status */
function classFor(status) {
  if (status === 400 || status === 422) {
    return ValidationError;
  }
  if (status === 401) {
    return AuthenticationError;
  }
  if (status === 402) {
    return InsufficientBalanceError;
  }
  if (status === 403) {
    return PermissionError;
  }
  if (status === 404) {
    return NotFoundError;
  }
  if (status === 409) {
    return ConflictError;
  }
  if (status === 429) {
    return RateLimitError;
  }
  if (status >= 500) {
    return ServerError;
  }
  return ApiError;
}

/**
 * Seconds to wait from a `retry-after` header: delay-seconds (`"3"`) or an HTTP date; `null` when absent, unreadable
 * or not in the future.
 * @param {string | null} value @param {number} [now] milliseconds since the epoch
 * @returns {number | null}
 */
export function retryAfterSeconds(value, now = Date.now()) {
  const s = (value ?? "").trim();
  if (!s) {
    return null;
  }
  if (/^\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    return n > 0 ? n : null;
  }
  const at = Date.parse(s);
  if (Number.isNaN(at)) {
    return null;
  }
  const wait = Math.ceil((at - now) / 1000);
  return wait > 0 ? wait : null;
}

const NAMED_MEMBERS = new Set([
  "code",
  "message",
  "requestId",
  "docsUrl",
  "fields",
  "alternatives",
]);

/** @param {any} err the `error` object of an answer @returns {Record<string, unknown> | null} */
function detailsOf(err) {
  if (!err || typeof err !== "object") {
    return null;
  }
  const rest = Object.fromEntries(
    Object.entries(err).filter(([k]) => !NAMED_MEMBERS.has(k))
  );
  return Object.keys(rest).length > 0 ? rest : null;
}

/**
 * The sentence for an error answer that does not carry our envelope (a proxy, an old server): what happened and what
 * to do about it, by kind of status, so a 401 never tells the reader to "retry in a moment".
 * @param {number} status @param {string} statusText
 */
export function fallbackMessage(status, statusText) {
  const head = `The request failed with HTTP ${status}${statusText ? ` (${statusText})` : ""}.`;
  if (status === 401) {
    return `${head} The API key is missing, wrong or revoked: check the \`apiKey\` option or APIDLY_API_KEY.`;
  }
  if (status === 403) {
    return `${head} The key or the member's role may not do this: check the key's scope.`;
  }
  if (status === 404 || status === 405) {
    return `${head} The answer did not come from the Apidly API: check the \`baseUrl\` option.`;
  }
  if (status === 429 || status >= 500) {
    return `${head} Retry in a moment, and contact support with the request id if it continues.`;
  }
  return `${head} Check the request, and contact support with the request id if it continues.`;
}

/**
 * Build the typed error for an HTTP failure.
 * @param {number} status @param {any} body parsed JSON, or null @param {Headers} headers @param {string} statusText
 */
export function errorFromResponse(status, body, headers, statusText) {
  const retry = retryAfterSeconds(headers.get("retry-after"));
  const Cls = classFor(status);
  return new Cls({
    status,
    code: currentCode(body?.error?.code ?? `http_${status}`),
    // A proxy or an old server can answer without our envelope: still one sentence that says what to do.
    message: body?.error?.message ?? fallbackMessage(status, statusText),
    requestId: headers.get("x-request-id") ?? body?.error?.requestId ?? null,
    retryAfter: retry,
    fields: Array.isArray(body?.error?.fields) ? body.error.fields : null,
    docsUrl:
      typeof body?.error?.docsUrl === "string" ? body.error.docsUrl : null,
    alternatives: Array.isArray(body?.error?.alternatives)
      ? body.error.alternatives
      : null,
    details: detailsOf(body?.error),
    body,
  });
}
