import fs from "node:fs";
import path from "node:path";

const SRC = path.resolve("src");
const EXTENSIONS = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];

function resolveImport(from: string, specifier: string): string | null {
  const base = specifier.startsWith("@/") ? path.join(SRC, specifier.slice(2)) : specifier.startsWith(".") ? path.resolve(path.dirname(from), specifier) : null;
  if (!base) return null;
  return EXTENSIONS.map((extension) => base + extension).find((file) => /\.tsx?$/.test(file) && fs.existsSync(file)) ?? null;
}

const withoutComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
const isDirective = (source: string, directive: string) => new RegExp(`^\\s*["']${directive}["']`).test(withoutComments(source));

/** The files a module pulls in at run time: static, re-exported and dynamic imports, no types. */
function importsOf(file: string, source: string): string[] {
  const specifiers = [
    ...source.matchAll(/^\s*(?:import|export)\s+(?!type\b)(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']/gm),
    ...source.matchAll(/\bimport\(\s*(?:\/\*[\s\S]*?\*\/\s*)?["']([^"']+)["']\s*\)/g),
  ].map((match) => match[1]);
  return specifiers.map((specifier) => resolveImport(file, specifier)).filter((found) => found !== null);
}

export interface ClientNamespaces {
  /** Top-level namespace → a file that uses it in the browser. */
  namespaces: Map<string, string>;
  /** Files whose useTranslations() argument is no plain text, so it can't be checked. */
  unreadable: string[];
}

/**
 * The message namespaces the browser code reachable from these files reads: everything
 * behind a "use client" file, following its imports but not into server actions.
 * `stopAt` files are not entered.
 */
export function clientNamespaces(entries: string[], stopAt: string[] = []): ClientNamespaces {
  const stops = new Set(stopAt.map((file) => path.resolve(file)));
  const seen = new Set<string>();
  const namespaces = new Map<string, string>();
  const unreadable: string[] = [];
  const queue = entries.map((entry) => ({ file: path.resolve(entry), client: false }));
  while (queue.length > 0) {
    const { file, client: fromClient } = queue.pop()!;
    if (stops.has(file)) continue;
    const source = fs.readFileSync(file, "utf8");
    if (isDirective(source, "use server")) continue;
    const client = fromClient || isDirective(source, "use client");
    const key = `${client}:${file}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const relative = path.relative(SRC, file);
    if (client) {
      for (const [, argument] of withoutComments(source).matchAll(/\buseTranslations\(\s*([^)]*?)\s*\)/g)) {
        const name = argument.match(/^["'`]([A-Za-z0-9_]+)(?:\.[A-Za-z0-9_.]+)?["'`]$/)?.[1];
        if (name) namespaces.set(name, namespaces.get(name) ?? relative);
        else unreadable.push(`${relative}: useTranslations(${argument})`);
      }
    }
    queue.push(...importsOf(file, source).map((next) => ({ file: next, client })));
  }
  return { namespaces, unreadable };
}
