// Both PDF preview routes with the encrypted invented fixture: a protected file asks
// for its password, a wrong one is rejected, the right one is read, and no response
// ever carries the submitted password. Runs the real route handlers against a
// throwaway SQLite database; only the session guard is mocked.
import fs from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("@/lib/auth", () => ({ requireAuth: async (): Promise<NextResponse | null> => null }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const PASSWORD = "clave-inventada-2026";
const WRONG_PASSWORD = "clave-equivocada-2026";
const pdfBytes = () => new Uint8Array(fs.readFileSync("tests/fixtures/pdf-encrypted.pdf"));

beforeAll(() => migrateTestDb());
beforeEach(() => clearFixtures());
afterAll(() => removeTestDb());

function request(path: string, password?: string) {
  const body = new FormData();
  body.append("file", new File([pdfBytes()], "inventado.pdf", { type: "application/pdf" }));
  if (password !== undefined) body.append("password", password);
  return new NextRequest(`http://arca.test${path}`, { method: "POST", body });
}

const routes = [
  {
    name: "statement import",
    path: "/api/import/preview",
    async post(password?: string) {
      const { POST } = await import("@/app/api/import/preview/route");
      return POST(request("/api/import/preview", password));
    },
  },
  {
    name: "payslip upload",
    path: "/api/payslips/preview",
    async post(password?: string) {
      const { POST } = await import("@/app/api/payslips/preview/route");
      return POST(request("/api/payslips/preview", password));
    },
  },
] as const;

describe.each(routes)("$name password flow", (route) => {
  it("asks for the password when the PDF is protected", async () => {
    const response = await route.post();
    const text = await response.text();
    expect(response.status).toBe(422);
    expect(JSON.parse(text)).toEqual({ error: "pdfPassword" });
    expect(text).not.toContain(PASSWORD);
    expect([...response.headers.values()].join(" ")).not.toContain(PASSWORD);
  });

  it("rejects a wrong password without echoing it", async () => {
    const response = await route.post(WRONG_PASSWORD);
    const text = await response.text();
    expect(response.status).toBe(422);
    expect(JSON.parse(text)).toEqual({ error: "pdfWrongPassword" });
    expect(text).not.toContain(WRONG_PASSWORD);
    expect([...response.headers.values()].join(" ")).not.toContain(WRONG_PASSWORD);
  });

  it("reads the PDF with the right password and does not echo it", async () => {
    const response = await route.post(PASSWORD);
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(text).not.toContain(PASSWORD);
    expect([...response.headers.values()].join(" ")).not.toContain(PASSWORD);
    const body = JSON.parse(text) as Record<string, unknown>;
    expect(JSON.stringify(body)).not.toContain(PASSWORD);
    if (route.path === "/api/import/preview") {
      expect(body.cardStatement).toBe(true);
    } else {
      expect(body.payslip).toMatchObject({ netPaid: 4_095_000 });
    }
  });

});
