#!/usr/bin/env node
/**
 * Runs the production build the way the Docker image does, without Docker:
 *   pnpm build && pnpm smoke
 *
 * Copies the pieces the Dockerfile copies (read from its `COPY --from=builder` lines, so
 * the two cannot drift apart) into a temporary folder, makes that folder read-only except
 * .next/cache, starts it through docker-entrypoint.mjs with a throwaway data folder, and
 * checks what breaks when a traced file or a pnpm link is missing: onboarding, sign-in, a
 * signed-in page, an avatar upload, reading a PDF, a clean stop, and
 * the backup before a new version.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "..");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "arca-smoke-"));
const app = path.join(work, "app");
const data = path.join(work, "data");

const EMAIL = "smoke@example.test";
const PASSWORD = "smoke-test-password";

function copyImageFiles() {
  const dockerfile = fs.readFileSync(path.join(root, "Dockerfile"), "utf8");
  const copies = [...dockerfile.matchAll(/^COPY --from=builder(?: --\S+)* \/app\/(\S+) \.\/(\S+)$/gm)];
  assert.ok(copies.length >= 5, "no COPY --from=builder lines found in the Dockerfile");
  for (const [, from, to] of copies) {
    const source = path.join(root, from);
    const target = path.join(app, to);
    // The builder stage writes an empty list when publish.yml did not make this file.
    if (from === "build/changes.json" && !fs.existsSync(source)) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, '{"since":null,"commits":[]}');
      continue;
    }
    assert.ok(fs.existsSync(source), `${from} is missing: run pnpm build first`);
    // Docker's COPY keeps symbolic links as they are.
    fs.cpSync(source, target, { recursive: true, verbatimSymlinks: true });
  }
  fs.copyFileSync(path.join(root, "docker-entrypoint.mjs"), path.join(app, "docker-entrypoint.mjs"));
  fs.mkdirSync(path.join(app, ".next/cache"), { recursive: true });
  fs.mkdirSync(data);
}

function assertNoOutsideLinks(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isSymbolicLink()) continue;
    const link = path.join(entry.parentPath, entry.name);
    const target = path.resolve(path.dirname(link), fs.readlinkSync(link));
    assert.ok(target.startsWith(app + path.sep) && fs.existsSync(target), `${path.relative(app, link)} points outside the image or at nothing`);
  }
}

function setWritable(dir, writable) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) setWritable(full, writable);
    else if (entry.isFile()) fs.chmodSync(full, writable ? 0o644 : 0o444);
  }
  fs.chmodSync(dir, writable ? 0o755 : 0o555);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

let running = null;

async function start(port) {
  const env = { PATH: process.env.PATH, HOME: work, NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: String(port), DB_PATH: path.join(data, "finance.db") };
  const child = spawn(process.execPath, ["./docker-entrypoint.mjs"], { cwd: app, env, stdio: ["ignore", "pipe", "pipe"] });
  running = { child, log: "" };
  child.stdout.on("data", (chunk) => (running.log += chunk));
  child.stderr.on("data", (chunk) => (running.log += chunk));
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(`the server exited with ${child.exitCode}`);
    try {
      return await fetch(`http://127.0.0.1:${port}/offline`);
    } catch {
      // Not listening yet.
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  throw new Error("the server did not start within 20 seconds");
}

async function stop() {
  const { child, log } = running;
  if (child.exitCode === null) {
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    await exited;
  }
  return log;
}

function sessionCookie(response) {
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith("session_token="));
  assert.ok(cookie, "no session cookie in the response");
  return cookie.split(";")[0];
}

async function expectJson(response, status, label) {
  const text = await response.text();
  assert.equal(response.status, status, `${label}: ${response.status} ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

/** Calls loginAction the way the browser does: its id comes from the build's manifest. */
async function signIn(base, password, next = "/") {
  const manifest = JSON.parse(fs.readFileSync(path.join(app, ".next/server/server-reference-manifest.json"), "utf8"));
  const [id] = Object.entries(manifest.node).find(([, action]) => action.exportedName === "loginAction");
  const body = new FormData();
  for (const [key, value] of Object.entries({ email: EMAIL, password, next, remember: "on" })) body.append(`_1_${key}`, value);
  body.append("0", '["$K1"]');
  return fetch(`${base}/login`, { method: "POST", headers: { "Next-Action": id, Origin: base }, body, redirect: "manual" });
}

function pdfForm(password) {
  const form = new FormData();
  form.append("file", new File([fs.readFileSync(path.join(root, "tests/fixtures/pdf-encrypted.pdf"))], "smoke.pdf", { type: "application/pdf" }));
  if (password) form.append("password", password);
  return form;
}

function assertPayslipUpgrade(sqlite, expectedPayslipId) {
  const columns = sqlite.prepare("PRAGMA table_info(payslips)").all().map((c) => c.name);
  assert.deepEqual(columns.filter((c) => ["document_type", "pay_date", "income_transaction_id", "income_created"].includes(c)).sort(), [
    "document_type",
    "income_created",
    "income_transaction_id",
    "pay_date",
  ]);
  const indexes = sqlite.prepare("PRAGMA index_list(payslips)").all().map((i) => i.name);
  assert.ok(indexes.includes("payslips_user_period_type_unique"), "the per-period-and-type index is missing");
  assert.ok(!indexes.includes("payslips_user_period_unique"), "the old per-period index was not dropped");
  const payslip = sqlite.prepare("SELECT id, document_type, net_paid FROM payslips WHERE id = ?").get(expectedPayslipId);
  assert.ok(payslip, "the payslip from the deployed database was lost");
  assert.equal(payslip.document_type, "salary");
}

/** Prove the standalone build upgrades a deployed 1.21.0 database before the fresh flow. */
async function checkUpgradePath(port) {
  const base = `http://127.0.0.1:${port}`;
  const dbFile = path.join(data, "finance.db");
  const Sqlite = createRequire(import.meta.url)("better-sqlite3");
  const old = new Sqlite(dbFile);
  old.pragma("foreign_keys = OFF");
  old.exec(fs.readFileSync(path.join(root, "tests/fixtures/db-1.21.0.sql"), "utf8"));
  old.pragma("foreign_keys = ON");
  const userId = Number(old.prepare("INSERT INTO users (email, name, password_hash, is_admin) VALUES (?, ?, ?, 0)").run("upgrade@example.test", "Upgrade User", "x").lastInsertRowid);
  const payslipId = Number(
    old
      .prepare(
        `INSERT INTO payslips (user_id, period_from, period_to, employer, total_earned, total_deducted, net_paid, source, file_name, shared)
         VALUES (?, '2026-10-01', '2026-10-31', 'Empresa Ejemplo S.A.S.', 4900000, 1326000, 3574000, 'pdf', 'octubre.pdf', 0)`,
      )
      .run(userId).lastInsertRowid,
  );
  old.close();

  // First boot runs the upgrade; /login reads the database so initDb runs.
  await start(port);
  const firstLogin = await fetch(`${base}/login`, { redirect: "manual" });
  assert.equal(firstLogin.status, 200, "the upgraded database did not serve /login on the first boot");
  await stop();
  const migrated = new Sqlite(dbFile, { readonly: true });
  assertPayslipUpgrade(migrated, payslipId);
  migrated.close();

  // Second boot is a no-op on the already-upgraded database.
  await start(port);
  const secondLogin = await fetch(`${base}/login`, { redirect: "manual" });
  assert.equal(secondLogin.status, 200, "the upgraded database did not serve /login on the second boot");
  await stop();
  const again = new Sqlite(dbFile, { readonly: true });
  assertPayslipUpgrade(again, payslipId);
  again.close();

  // Start the rest of the smoke on a clean data folder.
  fs.rmSync(data, { recursive: true, force: true });
  fs.mkdirSync(data);
  console.log("ok  the standalone build upgrades a deployed 1.21.0 database twice");
}

async function main() {
  copyImageFiles();
  assertNoOutsideLinks(app);
  setWritable(app, false);
  fs.chmodSync(path.join(app, ".next/cache"), 0o755);

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  await checkUpgradePath(port);
  await start(port);

  const json = { "Content-Type": "application/json" };
  const created = await fetch(`${base}/api/onboarding`, {
    method: "POST",
    headers: json,
    body: JSON.stringify({ email: EMAIL, firstName: "Smoke", lastName: "Test", password: PASSWORD }),
  });
  await expectJson(created, 200, "onboarding");
  const finished = await fetch(`${base}/api/onboarding/finish`, { method: "POST", headers: { ...json, cookie: sessionCookie(created) }, body: "{}" });
  await expectJson(finished, 200, "finish onboarding");
  console.log("ok  onboarding creates a user");

  const loginPage = await fetch(`${base}/login`, { redirect: "manual" });
  assert.equal(loginPage.status, 200, "/login");
  console.log("ok  /login answers 200");

  const wrong = await signIn(base, "not-the-password");
  assert.equal(wrong.headers.getSetCookie().some((value) => value.startsWith("session_token=")), false, "a wrong password signed in");
  const cookie = sessionCookie(await signIn(base, PASSWORD));
  console.log("ok  sign-in with the right password only");

  const home = await fetch(`${base}/`, { headers: { cookie }, redirect: "manual" });
  const html = await home.text();
  assert.equal(home.status, 200, "signed-in home page");
  assert.ok(html.includes("Smoke Test"), "the home page does not name the signed-in user");
  console.log("ok  a signed-in page renders");

  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const avatar = new FormData();
  avatar.append("file", new File([png], "avatar.png", { type: "image/png" }));
  const { url } = await expectJson(await fetch(`${base}/api/profile/avatar`, { method: "POST", headers: { cookie }, body: avatar }), 201, "avatar upload");
  const served = await fetch(base + url, { headers: { cookie } });
  assert.deepEqual(Buffer.from(await served.arrayBuffer()), png, "the avatar comes back different");
  console.log("ok  an upload is stored and served");

  // Payslips (1.22.0): a salary payslip saved with the income switch registers the
  // salary movement (Salary category, the seeded one), and the original file is stored
  // under the data dir and served authenticated, only to the owner.
  const savedPayslip = await expectJson(
    await fetch(`${base}/api/payslips/save`, {
      method: "POST",
      headers: { ...json, cookie },
      body: JSON.stringify({
        employer: "Empresa Ejemplo S.A.S.",
        periodFrom: "2026-12-01",
        periodTo: "2026-12-31",
        totalEarned: 4_900_000,
        totalDeducted: 1_326_000,
        netPaid: 3_574_000,
        documentType: "salary",
        payDate: "2026-12-31",
        registerIncome: true,
        source: "manual",
        fileName: null,
        lines: [{ name: "Sueldo", quantity: 30, unitValue: 150_000, earned: 4_500_000, deducted: null }],
      }),
    }),
    200,
    "payslip save",
  );
  assert.ok(savedPayslip.id > 0, "the payslip save returned no id");
  assert.equal(savedPayslip.income?.linked, false, "a fresh household has nothing to link: it must create the movement");
  assert.ok(savedPayslip.income?.transactionId > 0, "the salary movement was not registered");
  const payslipFile = new FormData();
  payslipFile.append("payslipId", String(savedPayslip.id));
  payslipFile.append("file", new File([fs.readFileSync(path.join(root, "tests/fixtures/pdf-encrypted.pdf"))], "desprendible.pdf", { type: "application/pdf" }));
  const attached = await expectJson(await fetch(`${base}/api/payslips/files`, { method: "POST", headers: { cookie }, body: payslipFile }), 201, "payslip file upload");
  const fileServed = await fetch(base + attached.url, { headers: { cookie } });
  assert.equal(fileServed.status, 200, "the payslip file is not served to its owner");
  const fileDenied = await fetch(base + attached.url);
  assert.equal(fileDenied.status, 401, "the payslip file leaks without a session");
  console.log("ok  a payslip registers its income and keeps its original file");

  // Both payslip screens render server-side (the saved row feeds the view data). The
  // smoke's fetch speaks the app's default locale (en), so the check is its title.
  for (const path of ["/payslips", "/payslips/historia"]) {
    const page = await fetch(base + path, { headers: { cookie }, redirect: "manual" });
    assert.equal(page.status, 200, `${path} does not render`);
    assert.ok((await page.text()).includes("Payslips"), `${path} lost its title`);
  }
  console.log("ok  the payslip screens render");

  // The right password gets past pdf.js; the invented text is no card statement.
  const noPassword = await fetch(`${base}/api/import/preview`, { method: "POST", headers: { cookie }, body: pdfForm() });
  assert.deepEqual(await expectJson(noPassword, 422, "PDF"), { error: "pdfPassword" });
  const read = await fetch(`${base}/api/payslips/preview`, { method: "POST", headers: { cookie }, body: pdfForm("clave-inventada-2026") });
  assert.notDeepEqual((await read.json()).error, "pdfPassword", "the PDF was not opened with its password");
  console.log("ok  PDF text extraction loads");

  // Alert capture: prove the standalone build can actually OCR. The same sample the
  // vitest OCR test renders (a fictional payroll alert) goes through the real endpoint:
  // the tesseract.js worker, the wasm core and the vendored language models all have to
  // load inside this read-only folder, offline, and the parser has to read the digits.
  const { alertSampleImage } = await import(path.join(root, "tests", "fixtures", "alert-sample-image.mjs"));
  const alertForm = new FormData();
  alertForm.append("file", new File([await alertSampleImage()], "alert.png", { type: "image/png" }));
  const alert = await fetch(`${base}/api/transactions/parse-alert`, { method: "POST", headers: { cookie }, body: alertForm });
  const parsedAlert = await expectJson(alert, 200, "alert OCR");
  assert.equal(parsedAlert.direction, "income", `alert OCR read the wrong direction: ${JSON.stringify(parsedAlert)}`);
  assert.equal(parsedAlert.salary, true, `alert OCR missed the payroll wording: ${JSON.stringify(parsedAlert)}`);
  assert.equal(parsedAlert.amount, 10453000, `alert OCR misread the amount: ${JSON.stringify(parsedAlert)}`);
  assert.equal(parsedAlert.date, "2026-12-23", `alert OCR misread the date: ${JSON.stringify(parsedAlert)}`);
  assert.equal(parsedAlert.duplicate, false);
  console.log("ok  the standalone build reads a bank alert screenshot");

  await stop();
  assert.ok(!fs.existsSync(path.join(data, "finance.db-wal")), "SIGTERM left the database open");
  console.log("ok  SIGTERM (docker stop) closes the database");

  fs.writeFileSync(path.join(data, ".arca-version"), "0.0.1");
  await start(port);
  const backups = fs.readdirSync(path.join(data, "backups")).filter((name) => name.includes("-v0.0.1-update"));
  assert.equal(backups.length, 1, "no backup was made before the new version");
  // Where the server gets it from: Next links the external packages in .next/node_modules.
  const modules = path.join(app, ".next/node_modules");
  const sqlite = fs.readdirSync(modules).find((name) => name.startsWith("better-sqlite3"));
  assert.ok(sqlite, "better-sqlite3 is not in .next/node_modules");
  const Database = createRequire(import.meta.url)(path.join(modules, sqlite));
  const backup = new Database(path.join(data, "backups", backups[0]), { readonly: true });
  assert.equal(backup.prepare("select count(*) as n from users").get().n, 1, "the backup has no user in it");
  backup.close();
  console.log("ok  the database is backed up before a new version");
}

let failed = false;
try {
  await main();
} catch (error) {
  failed = true;
  console.error(`FAILED  ${error.message}`);
}
if (running) {
  const log = await stop();
  const errors = log.split("\n").filter((line) => /EROFS|EACCES|error/i.test(line));
  if (failed) console.error(`--- server log\n${log}`);
  else if (errors.length > 0) {
    failed = true;
    console.error(`FAILED  the server logged errors:\n${errors.join("\n")}`);
  }
}
if (fs.existsSync(app)) setWritable(app, true);
fs.rmSync(work, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
