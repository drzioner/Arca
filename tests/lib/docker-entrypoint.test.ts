// docker-entrypoint.mjs stops with an explanation when the container's user can't write to
// the data folder, instead of letting SQLite fail with "unable to open database file".
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let work: string;

beforeAll(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "arca-entrypoint-"));
  fs.copyFileSync("docker-entrypoint.mjs", path.join(work, "docker-entrypoint.mjs"));
  // Stands in for the app: says it was started.
  fs.writeFileSync(path.join(work, "server.js"), 'console.log("server started");');
});
afterAll(() => {
  for (const name of fs.readdirSync(work)) fs.chmodSync(path.join(work, name), 0o755);
  fs.rmSync(work, { recursive: true, force: true });
});

function run(dbPath: string) {
  const { status, stdout, stderr } = spawnSync(process.execPath, ["docker-entrypoint.mjs"], { cwd: work, env: { ...process.env, DB_PATH: dbPath }, encoding: "utf8" });
  return { status, stdout, stderr };
}

// Root may write anywhere, so there is nothing to refuse.
describe.skipIf(process.getuid?.() === 0)("docker-entrypoint.mjs", () => {
  it("starts the app on a folder it can write to, creating it when needed", () => {
    const result = run(path.join(work, "new", "finance.db"));
    expect(result).toMatchObject({ status: 0, stderr: "" });
    expect(result.stdout).toContain("server started");
  });

  it("explains a data folder it can't write to", () => {
    const dir = path.join(work, "locked");
    fs.mkdirSync(dir);
    fs.chmodSync(dir, 0o555);
    const result = run(path.join(dir, "finance.db"));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`cannot write to ${dir}`);
    expect(result.stderr).toContain(`chown -R ${process.getuid!()}:${process.getgid!()}`);
    expect(result.stdout).not.toContain("server started");
  });

  it("explains a data folder it can't create", () => {
    const parent = path.join(work, "locked-parent");
    fs.mkdirSync(parent);
    fs.chmodSync(parent, 0o555);
    const result = run(path.join(parent, "data", "finance.db"));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`cannot write to ${path.join(parent, "data")}`);
  });

  it.each(["finance.db", "finance.db-wal"])("explains a %s left behind by another user", (name) => {
    const dir = path.join(work, `old-${name}`);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, name), "");
    fs.chmodSync(path.join(dir, name), 0o444);
    const result = run(path.join(dir, "finance.db"));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`cannot write to ${path.join(dir, name)}`);
  });
});
