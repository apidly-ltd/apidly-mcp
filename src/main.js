import { cancellableFetch, cancellableSleep } from "./cancel.js";
import { MCP_VERSION, SERVER_NAME } from "./constants.js";
import { createServer, UNTRUSTED_HINT } from "./protocol.js";
import { loadSdk } from "./sdk.js";
import { buildTools, formatError } from "./tools.js";

/** New servers one session may request unless --max-launches says otherwise: stops an agent that loops. */
export const DEFAULT_MAX_LAUNCHES = 10;

const HELP = `apidly-mcp ${MCP_VERSION}: Model Context Protocol server for Apidly (stdio)

Usage: apidly-mcp [--allow-writes] [--max-hourly-usd N] [--max-launches N] [--read-only] [--base-url URL]

  By default only the tools that read are offered: nothing can be launched, stopped, deleted or paid.

  --allow-writes      also offer the tools that change things (launch, start, stop, restart, destroy, labels, alerts,
                      schedules, SSH keys, top-up links). Money-spending and destructive ones still need confirm=true.
  --max-hourly-usd N  refuse any launch whose quoted price per running hour is above N US dollars
  --max-launches N    request at most N new servers in this session (default ${DEFAULT_MAX_LAUNCHES}, at most 1000)
  --read-only         offer only the tools that read, even with --allow-writes
  --base-url URL      API address (default https://apidly.com; env APIDLY_API_URL)
  --version           print the version
  --help              this text

Environment:
  APIDLY_API_KEY             the API key to act with (required). Use a read-only key to make changes impossible.
  APIDLY_MCP_ALLOW_WRITES    1 or true: same as --allow-writes
  APIDLY_MCP_MAX_HOURLY_USD  same as --max-hourly-usd
  APIDLY_MCP_MAX_LAUNCHES    same as --max-launches
  APIDLY_MCP_READ_ONLY       1 or true: same as --read-only

The server speaks JSON-RPC on stdin and stdout; logs go to stderr and never contain the key.
`;

/**
 * @param {string[]} argv
 * @param {{ env?: NodeJS.ProcessEnv, stdin?: NodeJS.ReadableStream, stdout?: { write: (s: string) => unknown }, stderr?: { write: (s: string) => unknown }, fetch?: typeof fetch }} [io]
 * @returns {Promise<number>} exit code
 */
export async function main(argv, io = {}) {
  const env = io.env ?? process.env;
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const on = (/** @type {unknown} */ v) =>
    ["1", "true", "yes"].includes(String(v ?? "").toLowerCase());
  let readOnly = on(env.APIDLY_MCP_READ_ONLY);
  let allowWrites = on(env.APIDLY_MCP_ALLOW_WRITES);
  /** @type {string | undefined} */
  let maxHourly = env.APIDLY_MCP_MAX_HOURLY_USD || undefined;
  /** @type {string | undefined} */
  let maxLaunchesRaw = env.APIDLY_MCP_MAX_LAUNCHES || undefined;
  /** @type {string | undefined} */
  let baseUrl;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") {
      stdout.write(HELP);
      return 0;
    }
    if (a === "--version" || a === "-v") {
      stdout.write(`${MCP_VERSION}\n`);
      return 0;
    }
    if (a === "--read-only") {
      readOnly = true;
    } else if (a === "--allow-writes") {
      allowWrites = true;
    } else if (a === "--max-hourly-usd") {
      maxHourly = argv[++i];
      if (!maxHourly) {
        stderr.write("apidly-mcp: --max-hourly-usd needs a value\n");
        return 2;
      }
    } else if (a === "--max-launches") {
      maxLaunchesRaw = argv[++i];
      if (!maxLaunchesRaw) {
        stderr.write("apidly-mcp: --max-launches needs a value\n");
        return 2;
      }
    } else if (a === "--base-url") {
      baseUrl = argv[++i];
      if (!baseUrl) {
        stderr.write("apidly-mcp: --base-url needs a value\n");
        return 2;
      }
    } else {
      stderr.write(`apidly-mcp: unknown option ${a}\n${HELP}`);
      return 2;
    }
  }
  /** @type {number | undefined} */
  let maxHourlyUsd;
  if (maxHourly !== undefined) {
    maxHourlyUsd = Number(maxHourly);
    if (!(/^\d{1,7}(\.\d{1,6})?$/.test(maxHourly) && maxHourlyUsd > 0)) {
      stderr.write(
        "apidly-mcp: --max-hourly-usd needs a positive US dollar amount such as 1.50\n"
      );
      return 2;
    }
  }
  const maxLaunches =
    maxLaunchesRaw === undefined
      ? DEFAULT_MAX_LAUNCHES
      : Number(maxLaunchesRaw);
  if (
    !(
      (maxLaunchesRaw === undefined || /^\d{1,4}$/.test(maxLaunchesRaw)) &&
      maxLaunches >= 1 &&
      maxLaunches <= 1000
    )
  ) {
    stderr.write(
      "apidly-mcp: --max-launches needs a whole number from 1 to 1000\n"
    );
    return 2;
  }
  const writes = allowWrites && !readOnly;
  const apiKey = (env.APIDLY_API_KEY ?? "").trim();
  if (!apiKey) {
    stderr.write(
      "apidly-mcp: set APIDLY_API_KEY (create a key in the console under API keys).\n"
    );
    return 2;
  }
  const { Apidly } = await loadSdk();
  const opts = {
    apiKey,
    ...(baseUrl ? { baseUrl } : {}),
    // A `notifications/cancelled` for a running tool call aborts its request and ends its retry pauses.
    fetch: cancellableFetch(io.fetch ?? globalThis.fetch),
    sleep: cancellableSleep(),
  };
  const client = new Apidly(opts);
  // Changes go through a client that never retries: a lost answer is reported to the model, never repeated blindly.
  const writeClient = new Apidly({ ...opts, maxRetries: 0 });
  const server = createServer({
    name: SERVER_NAME,
    version: MCP_VERSION,
    tools: buildTools(client, {
      readOnly,
      allowWrites: writes,
      writeClient,
      maxLaunches,
      ...(maxHourlyUsd === undefined ? {} : { maxHourlyUsd }),
    }),
    formatError,
    // The key never reaches the model, even if an error's text or an answer (a per-server error inside
    // stop_all_servers, a log line that printed it) were to carry it.
    redact: (t) => (apiKey.length >= 8 ? t.split(apiKey).join("[api key]") : t),
    instructions: `${
      writes
        ? `Manage an Apidly account. Tools that spend money or stop or delete things need confirm=true; tell the person the price (quote_launch) and ask before setting it. Never pay: create_topup_link only returns a link for the person.${maxHourlyUsd === undefined ? "" : ` Launches above $${maxHourlyUsd}/h are refused.`} At most ${maxLaunches} new servers can be requested in this session.`
        : "Read-only access to an Apidly account: plans, templates, servers, logs, usage, balance and endpoints. Changes are off; the person can start the server with --allow-writes to allow them."
    } ${UNTRUSTED_HINT}`,
  });
  stderr.write(
    `apidly-mcp ${MCP_VERSION} ready${writes ? ` (writes allowed${maxHourlyUsd === undefined ? "" : `, launches up to $${maxHourlyUsd}/h`}, at most ${maxLaunches} new servers)` : " (read-only)"}\n`
  );
  await server.serve(io.stdin ?? process.stdin, stdout);
  return 0;
}
