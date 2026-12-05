import pg from "pg";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));

export type Db = pg.Pool;

export function createPool(url: string): Db {
  return new pg.Pool({ connectionString: url, max: 10 });
}

/** Runs schema.sql (idempotent). Retries while the database is starting. */
export async function migrate(db: Db, attempts = 30): Promise<void> {
  const sqlPath = [join(here, "schema.sql"), join(here, "..", "src", "schema.sql")]
    .find((p) => { try { readFileSync(p); return true; } catch { return false; } });
  if (!sqlPath) throw new Error("schema.sql not found");
  const sql = readFileSync(sqlPath, "utf8");
  for (let i = 1; ; i++) {
    try { await db.query(sql); return; } catch (err) {
      if (i >= attempts) throw err;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}
