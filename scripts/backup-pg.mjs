import { spawn } from "node:child_process";
import {
  createCipheriv,
  createHash,
  randomBytes,
  scrypt,
} from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import pg from "pg";

export const projectDir = fileURLToPath(new URL("../", import.meta.url));
export const windowsPgBin = path.join(
  projectDir, "node_modules", "@embedded-postgres", "windows-x64", "native", "bin",
);
export const backupName = /^pg-\d{8}T\d{9}Z-[0-9a-f]{16}\.dump\.enc$/;
export const keyTables = [
  "users", "bookings", "orders", "payments", "student_cards", "card_ledger",
  "journal_entries", "journal_lines", "write_leases",
];

export function backupSettings() {
  const envFile = path.join(projectDir, ".env");
  if (existsSync(envFile)) {
    try {
      process.loadEnvFile(envFile);
    } catch (error) {
      if (error && (error.code === "EACCES" || error.code === "EPERM")) {
        if (!process.env.BACKUP_PASSPHRASE?.trim()) {
          throw new Error(
            "Cannot read .env due to file permissions and BACKUP_PASSPHRASE is not set in the environment.",
          );
        }
      } else {
        throw error;
      }
    }
  }
  const passphrase = process.env.BACKUP_PASSPHRASE;
  if (!passphrase?.trim()) throw new Error("Set BACKUP_PASSPHRASE before running.");
  return {
    passphrase,
    backupDir: path.resolve(projectDir, process.env.BACKUP_DIR || ".local-backups"),
  };
}

export async function deriveKey(passphrase, salt) {
  return promisify(scrypt)(passphrase, salt, 32, {
    N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024,
  });
}

export async function postgresTool(name) {
  const windows = process.platform === "win32";
  const executable = windows ? name + ".exe" : name;
  const searchPaths = (process.env.PATH || "").split(path.delimiter)
    .map((entry) => entry.replace(/^"(.*)"$/, "$1"))
    .filter((entry) => path.isAbsolute(entry));
  if (windows) searchPaths.push(windowsPgBin);
  for (const dir of searchPaths) {
    const candidate = path.join(dir, executable);
    if ((await stat(candidate).catch(() => null))?.isFile()) return candidate;
  }
  throw new Error(`Cannot find ${executable}. Add the matching PostgreSQL bin directory to PATH.`);
}

export function runTool(executable, args, { password, stdout = "inherit" } = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(PG|BACKUP_|LINE_|CLOUDFLARED_)|^(DATABASE_URL|TUNNEL_TOKEN)$/i.test(key),
  ));
  if (password) env.PGPASSWORD = password;
  env.PGCONNECT_TIMEOUT = "15";
  const child = spawn(executable, args, { env, stdio: ["ignore", stdout, "inherit"], windowsHide: true });
  const done = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${path.basename(executable)} failed (${signal ?? code}).`));
    });
  });
  return { child, done };
}

export async function tableCounts(client) {
  const counts = {};
  for (const table of keyTables) {
    const { rows } = await client.query(`SELECT count(*)::text AS count FROM public."${table}"`);
    counts[table] = rows[0].count;
  }
  return counts;
}

async function sourceUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const keyFile = path.join(projectDir, ".local-pg-key");
  const password = (await readFile(keyFile, "utf8").catch((error) => {
    if (error.code === "ENOENT") throw new Error("Set DATABASE_URL or start the local PostgreSQL first to create .local-pg-key.");
    throw error;
  })).trim();
  if (!password) throw new Error(".local-pg-key is empty.");
  const port = Number(process.env.PG_DEV_PORT || 55432);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PG_DEV_PORT.");
  return `postgresql://booking:${encodeURIComponent(password)}@127.0.0.1:${port}/postgres`;
}

async function writeArchive(pgDump, destination, digest, cipher, connection, snapshot, password) {
  const { child, done } = runTool(pgDump, [
    "--no-password", "--format=custom", "--compress=gzip:6", "--lock-wait-timeout=30s",
    "--dbname", connection, "--snapshot", snapshot,
  ], { password, stdout: "pipe" });
  const hashing = new Transform({
    transform(chunk, _, callback) {
      digest.update(chunk);
      callback(null, chunk);
    },
  });
  const copy = pipeline(child.stdout, cipher, hashing, createWriteStream(destination, {
    flags: "wx", mode: 0o600, flush: true,
  })).catch((error) => {
    child.kill();
    throw error;
  });
  const [dump, output] = await Promise.allSettled([done, copy]);
  if (output.status === "rejected") throw output.reason;
  if (dump.status === "rejected") throw dump.reason;
}

async function rotate(backupDir, keep) {
  const manifests = (await readdir(backupDir, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json") && backupName.test(entry.name.slice(0, -5)))
    .map((entry) => entry.name)
    .sort().reverse();
  const complete = [];
  for (const manifest of manifests) {
    const archive = path.join(backupDir, manifest.slice(0, -5));
    const info = await stat(archive).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (info?.isFile()) complete.push(manifest);
  }
  for (const name of complete.slice(keep)) {
    const manifest = path.join(backupDir, name);
    await rm(manifest, { force: true });
    await rm(manifest.slice(0, -5), { force: true });
  }
}

async function backup() {
  const { backupDir, passphrase } = backupSettings();
  const keep = Number(process.env.BACKUP_KEEP || 30);
  if (!Number.isSafeInteger(keep) || keep < 1) throw new Error("BACKUP_KEEP must be a positive integer.");
  const pgDump = await postgresTool("pg_dump");
  const connectionString = await sourceUrl();
  const dumpUrl = new URL(connectionString);
  if (!["postgres:", "postgresql:"].includes(dumpUrl.protocol) || !dumpUrl.hostname ||
      !dumpUrl.username || dumpUrl.pathname.length < 2) {
    throw new Error("DATABASE_URL must specify a PostgreSQL host, user and database.");
  }
  const allowedParams = [
    "sslmode",
    "sslrootcert",
    "sslcert",
    "sslkey",
    "channel_binding",
    "ssl",
    "connect_timeout",
    "application_name",
  ];
  for (const key of dumpUrl.searchParams.keys()) {
    if (!allowedParams.includes(key) ||
        dumpUrl.searchParams.getAll(key).length !== 1) {
      throw new Error(
        `DATABASE_URL only supports ${allowedParams.join(", ")} query parameters for backup.`,
      );
    }
  }
  const password = decodeURIComponent(dumpUrl.password) || process.env.PGPASSWORD;
  dumpUrl.password = "";
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await deriveKey(passphrase, salt);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  key.fill(0);

  await mkdir(backupDir, { recursive: true, mode: 0o700 });
  const createdAt = new Date().toISOString();
  const file = `pg-${createdAt.replace(/[-:.]/g, "")}-${randomBytes(8).toString("hex")}.dump.enc`;
  const destination = path.join(backupDir, file);
  const tempArchive = destination + ".part";
  const tempManifest = destination + ".json.part";
  const digest = createHash("sha256");
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 15000 });
  let published = false;
  let archiveMoved = false;
  try {
    await client.connect();
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL lock_timeout = '30s'");
    const { rows: [source] } = await client.query(
      "SELECT pg_export_snapshot() AS snapshot, current_setting('server_version_num') AS version",
    );
    const metadata = {
      version: 1, file, createdAt, format: "pg-custom-gzip",
      cipher: "aes-256-gcm", kdf: "scrypt-n131072-r8-p1",
      salt: salt.toString("hex"), iv: iv.toString("hex"),
      serverVersionNum: source.version, tableCounts: await tableCounts(client),
    };
    cipher.setAAD(Buffer.from(JSON.stringify(metadata)));
    await writeArchive(pgDump, tempArchive, digest, cipher, dumpUrl.href, source.snapshot, password);
    await client.query("COMMIT");
    const manifest = { metadata, sha256: digest.digest("hex"), tag: cipher.getAuthTag().toString("hex") };
    await writeFile(tempManifest, JSON.stringify(manifest, null, 2) + "\n", {
      flag: "wx", mode: 0o600, flush: true,
    });
    await rename(tempArchive, destination);
    archiveMoved = true;
    await rename(tempManifest, destination + ".json");
    published = true;
    console.log(`Backup completed: ${destination}.json`);
  } finally {
    await client.end().finally(async () => {
      if (!published) {
        await rm(tempArchive, { force: true });
        await rm(tempManifest, { force: true });
        if (archiveMoved) await rm(destination, { force: true });
      }
    });
  }
  await rotate(backupDir, keep);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await backup();
  } catch (error) {
    console.error("Backup failed:", error.message);
    process.exitCode = 1;
  }
}
