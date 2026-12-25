import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { clientNamespaces } from "../helpers/client-namespaces";
import { SIGN_IN_NAMESPACES, WIZARD_NAMESPACES, clientMessages, type Visitor } from "@/lib/client-messages";
import { isChromeless } from "@/components/shell/nav-config";
import { PUBLIC_PATHS } from "@/lib/public-paths";

const messages = JSON.parse(fs.readFileSync("messages/en.json", "utf8")) as Record<string, unknown>;

// The layout's own components are on every page. The app shell draws nothing of its own on
// a public page (the last test), but its confirm dialog can open there.
const SHELL = "src/components/shell/app-shell.tsx";
const LAYOUT = ["src/app/layout.tsx", "src/app/error.tsx", "src/app/not-found.tsx", "src/components/clear/confirm-dialog.tsx"];

function missing(page: string, shipped: string[]) {
  const { namespaces, unreadable } = clientNamespaces([...LAYOUT, page], [SHELL]);
  expect(unreadable).toEqual([]);
  expect(namespaces.size).toBeGreaterThan(3);
  return [...namespaces].filter(([name]) => !shipped.includes(name)).map(([name, file]) => `${name} (${file})`);
}

describe("messages sent to the public pages", () => {
  it.each([
    ["src/app/login/page.tsx", SIGN_IN_NAMESPACES],
    ["src/app/offline/page.tsx", SIGN_IN_NAMESPACES],
    ["src/app/register/page.tsx", WIZARD_NAMESPACES],
  ])("cover everything %s uses in the browser", (page, shipped) => expect(missing(page, shipped)).toEqual([]));

  it("list only namespaces that exist", () => {
    expect(WIZARD_NAMESPACES.filter((name) => !(name in messages))).toEqual([]);
  });

  it("notices a page that uses more than it gets", () => {
    expect(missing("src/app/register/page.tsx", SIGN_IN_NAMESPACES)).not.toEqual([]);
    expect(missing("src/app/budget/page.tsx", WIZARD_NAMESPACES)).not.toEqual([]);
  });

  it("go by path and by where the visitor can end up", () => {
    const names = (path: string, visitor: Visitor) => Object.keys(clientMessages(messages, path, visitor)).sort();
    const signIn = [...SIGN_IN_NAMESPACES].sort();
    const wizard = [...WIZARD_NAMESPACES].sort();
    expect(names("/login", "visitor")).toEqual(signIn);
    expect(names("/offline", "visitor")).toEqual(signIn);
    expect(names("/register", "visitor")).toEqual(wizard);
    // The sign-in page sends them to the wizard, and members to the app, keeping the layout.
    expect(names("/login", "joining")).toEqual(wizard);
    for (const path of ["/login", "/register", "/offline"]) expect(clientMessages(messages, path, "member")).toBe(messages);
    for (const path of ["/", "/budget", "/loginx", ""]) expect(clientMessages(messages, path, "visitor")).toBe(messages);
  });

  it("leave out the app shell because it draws nothing there", () => {
    // Also under a public path: a 404 there renders inside the layout like any page.
    for (const path of PUBLIC_PATHS.flatMap((path) => [path, `${path}/x`])) {
      expect(clientMessages(messages, path, "joining"), path).not.toHaveProperty("nav");
      expect(isChromeless(path), path).toBe(true);
    }
    for (const path of ["/", "/budget", "/registered", "/login-help"]) {
      expect(clientMessages(messages, path, "joining"), path).toBe(messages);
      expect(isChromeless(path), path).toBe(false);
    }
    expect(fs.readFileSync(SHELL, "utf8")).toContain("const chromeless = isChromeless(pathname) ||");
  });
});
