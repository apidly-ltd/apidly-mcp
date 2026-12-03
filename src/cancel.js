import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The abort signal of the tool call being served. `createServer` runs every `tools/call` inside it, and the SDK client
 * built in `main.js` reads it through `cancellableFetch`, so a `notifications/cancelled` aborts the HTTP request
 * without threading a signal through every tool.
 * @type {AsyncLocalStorage<AbortSignal>}
 */
export const callSignal = new AsyncLocalStorage();

/**
 * One signal that aborts when either does (`AbortSignal.any` needs Node 20.3; this package supports Node 18).
 * @param {AbortSignal} a @param {AbortSignal} b
 */
function either(a, b) {
  const ctl = new AbortController();
  for (const s of [a, b]) {
    if (s.aborted) {
      ctl.abort(s.reason);
      break;
    }
    s.addEventListener("abort", () => ctl.abort(s.reason), { once: true });
  }
  return ctl.signal;
}

/**
 * `fetch` that also stops when the current tool call is cancelled.
 * @param {typeof fetch} base
 * @returns {typeof fetch}
 */
export function cancellableFetch(base) {
  return (input, init) => {
    const outer = callSignal.getStore();
    if (!outer) {
      return base(input, init);
    }
    const own = init?.signal;
    return base(input, {
      ...init,
      signal: own ? either(own, outer) : outer,
    });
  };
}

/**
 * A `sleep` (the SDK's retry pause) that ends with an error as soon as the current tool call is cancelled, so a
 * cancelled read is not retried.
 * @param {(ms: number) => Promise<void>} [base]
 * @returns {(ms: number) => Promise<void>}
 */
export function cancellableSleep(
  base = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
) {
  return (ms) => {
    const outer = callSignal.getStore();
    if (!outer) {
      return base(ms);
    }
    if (outer.aborted) {
      return Promise.reject(outer.reason);
    }
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(outer.reason);
      outer.addEventListener("abort", onAbort, { once: true });
      base(ms).then(
        () => {
          outer.removeEventListener("abort", onAbort);
          resolve(undefined);
        },
        (e) => {
          outer.removeEventListener("abort", onAbort);
          reject(e);
        }
      );
    });
  };
}
