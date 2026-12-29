import { once } from "node:events";
import { createDecipheriv, createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import {
  backupName, backupSettings, deriveKey, keyTables, postgresTool, runTool,
  windowsPgBin,
} from "./backup-pg.mjs";

function validateManifest(manifest, manifestPath) {
  const metadata = manifest?.metadata;
  if (metadata?.version !== 1 || metadata.format !== "pg-custom-gzip" ||
      metadata.cipher !== "aes-256-gcm" || metadata.kdf !== "scrypt-n131072-r8-p1" ||
      typeof metadata.file !== "string" || !backupName.test(metadata.file) ||
      path.basename(manifestPath) !== metadata.file + ".json" ||
      !/^[0-9a-f]{32}$/.test(metadata.salt) || !/^[0-9a-f]{24}$/.test(metadata.iv) ||
      !/^[0-9a-f]{64}$/.test(manifest.sha256) || !/^[0-9a-f]{32}$/.test(manifest.tag) ||
      !keyTables.every((name) => typeof metadata.tableCounts?.[name] === "string" &&
        /^\d+$/.test(metadata.tableCounts[name]))) {
    throw new Error("Invalid or unsupported backup manifest.");
  }
}

async function verifyArchive(manifest, archive, passphrase, destination) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(archive)) hash.update(chunk);
  if (hash.digest("hex") !== manifest.sha256) throw new Error("Backup SHA-256 mismatch.");

  const { metadata, tag } = manifest;
  const key = await deriveKey(passphrase, Buffer.from(metadata.salt, "hex"));
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(metadata.iv, "hex"));
  key.fill(0);
  decipher.setAAD(Buffer.from(JSON.stringify(metadata)));
  decipher.setAuthTag(Buffer.from(tag, "hex"));
  await pipeline(createReadStream(archive), decipher, destination
    ? createWriteStream(destination, { flags: "wx", mode: 0o600 })
    : new Writable({ write(_chunk, _encoding, callback) { callback(); } }));
}

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function stopCluster(cluster, databaseDir) {
  const child = cluster.process;
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform !== "win32") {
    await cluster.stop();
    return;
  }
  const stopped = once(child, "exit");
  const { done } = runTool(path.join(windowsPgBin, "pg_ctl.exe"), [
    "-D", databaseDir, "stop", "-m", "fast", "-w", "-t", "30",
  ]);
  await done;
  await stopped;
  cluster.process = undefined;
}

// The v1 manifest authenticates counts for nine tables. Read the authenticated
// archive's COPY sections for independent reference counts for the other tables.
async function archiveCounts(pgRestore, dump) {
  const { child, done } = runTool(pgRestore, [
    "--data-only", "--schema=public", "--file=-", dump,
  ], { stdout: "pipe" });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const counts = new Map();
  let table;
  let count = 0n;
  async function readCounts() {
    for await (const line of lines) {
      if (table !== undefined) {
        if (line === "\\.") {
          counts.set(table, (counts.get(table) ?? 0n) + count);
          table = undefined;
        } else {
          count++;
        }
        continue;
      }
      const copy = /^COPY public\.([a-z_][a-z_0-9]*) \(.*\) FROM stdin;$/.exec(line);
      if (copy) {
        table = copy[1];
        count = 0n;
      } else if (line.startsWith("COPY public.")) {
        throw new Error("Unsupported public table COPY header in backup.");
      }
    }
    if (table !== undefined) throw new Error("Unterminated COPY data for " + table);
  }
  await Promise.all([done, readCounts().catch((error) => {
    child.kill();
    throw error;
  })]);
  return counts;
}

async function verifyCounts(client, expected, manifestCounts) {
  const { rows: tables } = await client.query(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename",
  );
  const restored = Object.create(null);
  const differences = [];
  for (const { tablename } of tables) {
    const quoted = '"' + tablename.replaceAll('"', '""') + '"';
    const { rows: [row] } = await client.query("SELECT count(*)::text AS total FROM public." + quoted);
    restored[tablename] = row.total;
    const archiveCount = expected.get(tablename)?.toString();
    if (archiveCount !== row.total) {
      differences.push({ table: tablename, archive: archiveCount ?? "missing COPY data", restored: row.total });
    }
  }
  for (const [table, count] of expected) {
    if (!Object.hasOwn(restored, table)) {
      differences.push({ table, archive: count.toString(), restored: "missing table" });
    }
  }
  for (const [table, count] of Object.entries(manifestCounts)) {
    if (restored[table] !== count) {
      differences.push({ table, manifest: count, restored: restored[table] ?? "missing table" });
    }
  }
  console.table(restored);
  if (differences.length) {
    console.error(JSON.stringify(differences, null, 2));
    throw new Error("Restored table row counts differ from the authenticated backup.");
  }
}

async function verifyAccounting(client, isolatedUrl) {
  // Import the current application rules with its pool bound to the temporary
  // cluster. The adapter uses only the explicitly connected read-only client.
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = isolatedUrl;
  let check;
  try {
    ({ check } = await import("../apps/api/src/accounting.ts"));
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  }
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    const result = await check({
      rows: async (sql) => (await client.query(sql)).rows,
      // The online check persists an audit run. The drill only returns it.
      insert: async (_table, fields) => fields,
    });
    console.table(result.summary);
    if (result.issues.length) {
      console.error(JSON.stringify(result.issues, null, 2));
      const { rows } = await client.query(
        `select c.id, c.balance_points::text, c.reserved_points::text,
          c.available_value_minor::text, c.reserved_value_minor::text,
          coalesce(sum(l.available_points_delta),0)::text as ledger_available_points,
          coalesce(sum(l.reserved_points_delta),0)::text as ledger_reserved_points,
          coalesce(sum(l.available_value_delta_minor),0)::text as ledger_available_minor,
          coalesce(sum(l.reserved_value_delta_minor),0)::text as ledger_reserved_minor
        from student_cards c left join card_ledger l on l.card_id=c.id group by c.id
        having (c.balance_points,c.reserved_points,c.available_value_minor,c.reserved_value_minor)
          <> (coalesce(sum(l.available_points_delta),0),coalesce(sum(l.reserved_points_delta),0),
              coalesce(sum(l.available_value_delta_minor),0),coalesce(sum(l.reserved_value_delta_minor),0))
        `,
      );
      if (rows.length) console.error("Card / ledger differences:", JSON.stringify(rows));
      const journals = await client.query(
        `select e.id, count(l.id)::text as line_count,
          sum(l.debit_minor)::text as debits_minor, sum(l.credit_minor)::text as credits_minor
        from journal_entries e left join journal_lines l on l.entry_id=e.id group by e.id
        having sum(l.debit_minor) is distinct from sum(l.credit_minor) or count(l.id)<2`,
      );
      if (journals.rows.length) console.error("Unbalanced journals:", JSON.stringify(journals.rows));
      if (result.summary.HASH_CHAIN) {
        const { rows: hashes } = await client.query(
          `with chain as (
            select id, card_id, sequence_no, row_number() over w as expected_sequence,
              entry_hash, ledger_hash(l) as expected_hash, previous_hash,
              lag(entry_hash,1,repeat('0',64)) over w as expected_previous_hash
            from card_ledger l window w as (partition by card_id order by sequence_no)
          )
          select * from chain where (sequence_no, entry_hash, previous_hash)
            is distinct from (expected_sequence, expected_hash, expected_previous_hash)`,
        );
        console.error("Ledger hash chain differences:", JSON.stringify(hashes));
      }
      throw new Error("Restored database failed accounting reconciliation.");
    }
  } finally {
    await client.query("ROLLBACK");
  }
}

async function restoreInTemp(manifest, archive, passphrase) {
  const pgRestore = await postgresTool("pg_restore");
  const { default: Embedded } = await import("embedded-postgres");
  const port = await freePort();
  const password = randomBytes(24).toString("hex");
  const user = "restore_verifier";
  const host = "127.0.0.1";
  const database = "postgres";
  const temp = await mkdtemp(path.join(tmpdir(), "booking-restore-"));
  const databaseDir = path.join(temp, "pgdata");
  const dump = path.join(temp, "archive.dump");
  let cluster;
  try {
    await verifyArchive(manifest, archive, passphrase, dump);
    console.log("Backup SHA-256 and AES-256-GCM verified.");
    const expectedCounts = await archiveCounts(pgRestore, dump);
    cluster = new Embedded({
      databaseDir, user, password, port, persistent: true,
      authMethod: "scram-sha-256",
      initdbFlags: ["--encoding=UTF8", "--locale=C"],
      postgresFlags: ["-h", host, "-c", "timezone=UTC", "-c", "unix_socket_directories="],
      onLog: (message) => process.stderr.write(message),
    });
    await cluster.initialise();
    await cluster.start();
    const { done } = runTool(pgRestore, [
      "--no-password", "--single-transaction", "--exit-on-error",
      "--no-owner", "--no-privileges", "--no-tablespaces",
      "--no-subscriptions", "--no-publications",
      "--host", host, "--port", String(port), "--username", user, "--dbname", database, dump,
    ], { password });
    await done;
    const client = new pg.Client({
      host, port, user, database, password, ssl: false, connectionTimeoutMillis: 15000,
    });
    try {
      await client.connect();
      await verifyCounts(client, expectedCounts, manifest.metadata.tableCounts);
      await verifyAccounting(client, `postgresql://${user}:${password}@${host}:${port}/${database}`);
    } finally {
      await client.end();
    }
  } finally {
    try {
      if (cluster) await stopCluster(cluster, databaseDir);
      await rm(temp, { recursive: true, force: true, maxRetries: 4 });
    } catch (error) {
      throw new Error(`Restore cleanup failed in ${temp}: ${error.message}`, { cause: error });
    }
  }
  console.log("Isolated restore, table counts and all six accounting checks verified.");
}

async function main() {
  const { values, positionals } = parseArgs({
    options: { restore: { type: "boolean" }, help: { type: "boolean", short: "h" } },
    allowPositionals: true,
  });
  if (values.help) {
    console.log("Usage: node scripts/restore-verify.mjs [--restore] <backup.dump.enc.json>");
    return;
  }
  if (positionals.length !== 1) throw new Error("Supply exactly one backup manifest (.dump.enc.json).");
  const { backupDir, passphrase } = backupSettings();
  const input = positionals[0];
  const manifestPath = path.basename(input) === input ? path.join(backupDir, input) : path.resolve(input);
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  validateManifest(manifest, manifestPath);
  const archive = path.join(path.dirname(manifestPath), manifest.metadata.file);
  if (values.restore) {
    await restoreInTemp(manifest, archive, passphrase);
  } else {
    await verifyArchive(manifest, archive, passphrase);
    console.log("Backup SHA-256 and AES-256-GCM verified.");
  }
}

try {
  await main();
} catch (error) {
  console.error("Restore verification failed:", error.message);
  process.exitCode = 1;
}
