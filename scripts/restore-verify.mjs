import { once } from "node:events";
import { createDecipheriv, createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import {
  backupName, backupSettings, deriveKey, keyTables, postgresTool, runTool,
  tableCounts, windowsPgBin,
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
      const counts = await tableCounts(client);
      for (const table of keyTables) {
        const expected = manifest.metadata.tableCounts[table];
        if (counts[table] !== expected) {
          throw new Error(`Row count mismatch for ${table}: expected ${expected}, restored ${counts[table]}.`);
        }
      }
      console.table(counts);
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
  console.log("Isolated restore and key table row counts verified.");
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
