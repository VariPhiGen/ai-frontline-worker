// Writes the event log's OpenAPI file to tools/openapi/event-log.openapi.json.
import { writeFileSync, mkdirSync } from "node:fs";
import { openApi } from "./openapi.js";
const out = new URL("../../../tools/openapi/", import.meta.url);
mkdirSync(out, { recursive: true });
const url = process.env.EVENT_LOG_PUBLIC_URL ?? "http://localhost:8080";
writeFileSync(new URL("event-log.openapi.json", out), JSON.stringify(openApi(url), null, 2) + "\n");
console.log(`tools/openapi/event-log.openapi.json (server ${url})`);
