import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import * as schema from "./schema.ts";
pg.types.setTypeParser(1082, (value) => value); // A SQL DATE is a calendar label, not an instant.
export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  options: "-c timezone=UTC -c idle_in_transaction_session_timeout=15000",
  max: 24,
  keepAlive: true,
  connectionTimeoutMillis: 10000,
});
pool.on("error", err => console.error("pg pool error", err));
export const db = drizzle(pool, { schema });
export { schema };
export async function migrate() {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("select pg_advisory_xact_lock(89775)");
    await c.query(
      "create table if not exists booking_schema_versions(name text primary key,digest text not null)",
    );
    for (const name of ["001", "002", "003", "004", "005", "006", "007", "008", "009", "010", "011", "012", "013", "014", "015", "016", "017", "018", "019", "020", "021", "022", "023"]) {
      const sql = readFileSync(
        new URL("../migrations/" + name + ".sql", import.meta.url),
        "utf8",
      ).replaceAll("\r\n", "\n");
      const digest = createHash("sha256").update(sql).digest("hex");
      const old = (
        await c.query(
          "select digest from booking_schema_versions where name=$1",
          [name],
        )
      ).rows[0];
      if (old) {
        if (old.digest !== digest) throw Error("Migration changed: " + name);
        continue;
      }
      await c.query(sql);
      await c.query("insert into booking_schema_versions values($1,$2)", [
        name,
        digest,
      ]);
    }
    await c.query("commit");
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}
