// Bundles studio-core for the Mac app's JavaScriptCore: `node packages/studio-core/mac/build.mjs` writes
// apps/mac/build/studio-core.js, which scripts/build-mac.sh copies into the signed app
/* global URL, process, console */
import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("./entry.ts", import.meta.url));
export const OUTPUT = fileURLToPath(new URL("../../../apps/mac/build/studio-core.js", import.meta.url));

/** The bundle text; JavaScriptCore on macOS 26 runs ES2022 */
export async function bundleForMac() {
  const result = await build({ entryPoints: [entry], bundle: true, format: "iife", platform: "browser", target: "es2022", write: false, legalComments: "none", minify: true, logLevel: "silent" });
  return result.outputFiles[0].text;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await mkdir(fileURLToPath(new URL("../../../apps/mac/build/", import.meta.url)), { recursive: true });
  await writeFile(OUTPUT, await bundleForMac());
  console.log(`wrote ${OUTPUT}`);
}
