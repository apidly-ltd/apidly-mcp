import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Loads the JavaScript SDK. This package carries a copy of the apidly-js sources under `vendor/sdk`, so it has no
 * runtime dependencies.
 * @returns {Promise<typeof import("../vendor/sdk/index.js")>}
 */
export async function loadSdk() {
  for (const rel of ["../vendor/sdk/index.js"]) {
    const file = fileURLToPath(new URL(rel, import.meta.url));
    if (existsSync(file)) {
      return import(pathToFileURL(file).href);
    }
  }
  throw new Error("The Apidly SDK is missing from this installation.");
}
