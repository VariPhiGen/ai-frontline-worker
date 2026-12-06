// Writes one OpenAPI JSON per module into tools/openapi/ (the worker engine turns these into tools).
import { writeFileSync, mkdirSync } from "node:fs";
import { SPECS } from "./specs.mjs";
const out = new URL("../../../tools/openapi/", import.meta.url);
mkdirSync(out, { recursive: true });
for (const [name, spec] of Object.entries(SPECS)) {
  writeFileSync(new URL(`${name}.openapi.json`, out), JSON.stringify(spec, null, 2) + "\n");
  console.log(`tools/openapi/${name}.openapi.json  (${Object.keys(spec.paths).length} paths)`);
}
