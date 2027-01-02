import { existsSync, readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import pg from "pg";
process.chdir(fileURLToPath(new URL("../", import.meta.url)));
if (existsSync(".env")) process.loadEnvFile(".env");
async function portForTest() {
  const server = createServer();
  await new Promise((ok, reject) =>
    server.once("error", reject).listen(0, "127.0.0.1", ok),
  );
  const port = server.address().port;
  await new Promise((ok) => server.close(ok));
  return port;
}
export async function run(mode, seedFn) {
  const test = mode === "test";
  if (
    !test &&
    process.env.NODE_ENV === "production" &&
    (!process.env.DATABASE_URL || mode === "dev" || mode === "seed")
  )
    throw Error(
      "Production requires DATABASE_URL, migrate + start, no demo seed",
    );
  let db;
  try {
    if ((test && process.env.CI_EXTERNAL_PG !== "1") || !process.env.DATABASE_URL) {
      const { default: Embedded } = await import("embedded-postgres");
      process.env.EMBEDDED_LOCAL = "1";
      const databaseDir = test
        ? mkdtempSync(path.resolve(".test-pg-"))
        : path.resolve(".local-pg-data");
      const port = test
        ? await portForTest()
        : Number(process.env.PG_DEV_PORT || 55432);
      let password = randomBytes(24).toString("hex");
      if (!test) {
        if (!existsSync(".local-pg-key"))
          writeFileSync(".local-pg-key", password, { flag: "wx", mode: 0o600 });
        password = readFileSync(".local-pg-key", "utf8").trim();
      }
      process.env.DATABASE_URL =
        "postgresql://booking:" + password + "@127.0.0.1:" + port + "/postgres";
      db = new Embedded({
        databaseDir,
        user: "booking",
        password,
        port,
        persistent: !test,
        authMethod: "scram-sha-256",
        initdbFlags: ["--encoding=UTF8", "--locale=C"],
        postgresFlags: ["-h", "127.0.0.1", "-c", "timezone=UTC"],
        onLog: () => {},
      });
      if (!existsSync(path.join(databaseDir, "PG_VERSION")))
        await db.initialise();
      await db.start();
      if (mode === "dev") process.env.LOCAL_DEMO = "1";
    }
    const client = new pg.Client({
      connectionString: process.env.DATABASE_URL,
    });
    await client.connect();
    console.log((await client.query("show server_version")).rows[0]);
    await client.end();
    if (mode === "probe") return;
    if (mode === "pg") {
      await new Promise((ok) => process.once("SIGINT", ok));
      return;
    }
    if (test)
      Object.assign(process.env, {
        NODE_ENV: "test",
        NODE_ID: "local",
        LEASE_EPOCH: "1",
        SECURE_COOKIE: "false",
        BANK_CODE: "006",
        BANK_ACCOUNT: "1248402010201250",
        DEMO_PASSWORD: "Test-local-5678",
        ISOLATED_TEST: "1",
      });
    const { pool, migrate } = await import("@booking/db");
    try {
      if (mode !== "start") await migrate();
      if (
        ["seed", "test"].includes(mode) ||
        (process.env.LOCAL_DEMO === "1" && mode === "dev")
      )
        await (seedFn ?? (await import("./seed.mjs")).seed)();
      if (test) {
        const args = process.argv.slice(3);
        const targets = args.length ? args : ["tests"];
        const child = spawn(
          process.execPath,
          [
            "node_modules/vitest/vitest.mjs",
            "run",
            "--no-file-parallelism",
            ...targets,
          ],
          { stdio: "inherit", windowsHide: true },
        );
        process.exitCode = await new Promise((ok) =>
          child.once("exit", (code) => ok(code ?? 1)),
        );
      } else if (["dev", "start"].includes(mode)) {
        const { start } = await import("../apps/api/src/server.ts");
        await start();
      }
    } finally {
      await pool.end();
    }
  } finally {
    if (db?.process && process.platform === "win32") {
      const dir = db.options.databaseDir;
      const ctl = path.resolve(
        "node_modules/@embedded-postgres/windows-x64/native/bin/pg_ctl.exe",
      );
      if (
        existsSync(ctl) &&
        existsSync(path.join(dir, "postmaster.pid")) &&
        readFileSync(path.join(dir, "postmaster.pid"), "utf8").split(
          /\s/,
        )[0] === String(db.process.pid)
      ) {
        const status = spawnSync(ctl, ["-D", dir, "stop", "-m", "fast", "-w"], {
          windowsHide: true,
        }).status;
        if (status === 0) {
          db.process = undefined;
          if (
            test &&
            path.dirname(dir) === process.cwd() &&
            path.basename(dir).startsWith(".test-pg-")
          )
            (await import("node:fs")).rmSync(dir, {
              recursive: true,
              force: true,
              maxRetries: 4,
            });
        }
      }
    }
    if (db?.process?.exitCode === null) await db.stop();
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url))
  await run(process.argv[2] || "dev");
