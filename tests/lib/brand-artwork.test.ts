// The local Colombian brand artwork (src/lib/brand-artwork/): every file was downloaded
// from the internet before entering the repo, so each one must stay inside the sanitised
// subset — drawing elements only, no script, no event handlers, no data URIs, no external
// references, and ids namespaced by brand so two logos can share a page.
// Rules record: docs/colombian-brand-logos.md.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The subset the app embeds. Anything outside it (script, image, text, use, foreignObject,
// editor metadata namespaces, …) is rejected. Package icons (@thesvg/icons) are excluded:
// they ship inside a dependency, not through the download pipeline this guards.
const ALLOWED_ELEMENTS = new Set([
  "svg", "g", "path", "rect", "circle", "ellipse", "polygon", "defs",
  "linearGradient", "radialGradient", "stop", "clipPath", "mask",
]);

const ART_DIR = path.resolve(import.meta.dirname, "../../src/lib/brand-artwork");

function tagsOf(svg: string): string[] {
  return [...svg.matchAll(/<(\/?)([A-Za-z_][\w:.-]*)/g)].map((m) => m[2].replace(/^.*:/, ""));
}

describe("the local brand artwork", () => {
  const files = readdirSync(ART_DIR).filter((f) => f.endsWith(".ts"));

  it("has one file per brand, each with slug, title, hex and svg", () => {
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const source = readFileSync(path.join(ART_DIR, file), "utf8");
      expect(source, file).toMatch(/export const slug = "[a-z0-9-]+";/);
      expect(source, file).toMatch(/export const title = "[^"]+";/);
      expect(source, file).toMatch(/export const hex = "[0-9a-fA-F]{6}";/);
      expect(source, file).toContain("export const svg = `<svg ");
    }
  });

  for (const file of files) {
    describe(file, () => {
      const source = readFileSync(path.join(ART_DIR, file), "utf8");
      const svg = source.match(/export const svg = `([\s\S]*)`;/)![1];

      it("uses drawing elements only", () => {
        const tags = tagsOf(svg);
        expect(tags.length, file).toBeGreaterThan(0);
        for (const tag of tags) {
          expect(ALLOWED_ELEMENTS.has(tag), `<${tag}> in ${file}`).toBe(true);
        }
      });

      it("carries no script, event attributes, foreignObject, image or use", () => {
        expect(svg).not.toMatch(/<script|<image|<use|<text|<foreignObject|<object|<iframe/i);
        expect(svg, file).not.toMatch(/\son\w+\s*=/i);
      });

      it("carries no data URIs and no external references", () => {
        expect(svg, file).not.toContain("data:");
        // every url( and href must stay inside the file: fragments only
        for (const ref of svg.matchAll(/url\(\s*(['"]?)([^)]*)\1\s*\)/g)) {
          expect(ref[2].startsWith("#"), `url(${ref[2]}) in ${file}`).toBe(true);
        }
        for (const ref of svg.matchAll(/(?:xlink:)?href\s*=\s*["']([^"']*)["']/g)) {
          expect(ref[1].startsWith("#"), `href="${ref[1]}" in ${file}`).toBe(true);
        }
      });

      it("keeps style without url() and fills every id with the brand prefix", () => {
        expect(svg, file).not.toMatch(/style\s*=\s*["'][^"']*url\(/i);
        expect(svg, file).not.toMatch(/<style/i);
        const prefix = path.basename(file, ".ts");
        const ids = [...svg.matchAll(/\bid="([^"]*)"/g)].map((m) => m[1]);
        expect(new Set(ids).size, `duplicate ids in ${file}`).toBe(ids.length);
        for (const id of ids) {
          expect(id.startsWith(`${prefix}-`), `id "${id}" in ${file}`).toBe(true);
        }
        // every url(#id) points at an id that exists in the same file
        for (const ref of svg.matchAll(/url\(#([^)]*)\)/g)) {
          expect(ids, `url(#${ref[1]}) missing in ${file}`).toContain(ref[1]);
        }
      });

      it("scales through a viewBox with no fixed pixel size", () => {
        expect(svg, file).toMatch(/<svg[^>]*viewBox="[^"]+"/);
        expect(svg, file).not.toMatch(/<svg[^>]*\swidth="/);
        expect(svg, file).not.toMatch(/<svg[^>]*\sheight="/);
      });
    });
  }
});
