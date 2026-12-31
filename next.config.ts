import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

// On every response. Arca never shows itself in a frame and has no plug-in content. There
// is no script-src: Next's inline scripts would need a nonce on every page.
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'" },
];

const nextConfig: NextConfig = {
  // Visited screens stay on the device and show at once; DataVersionSync drops them all
  // as soon as anything is written (app/actions/data-version.ts).
  experimental: {
    staleTimes: { dynamic: 3600, static: 3600 },
  },
  poweredByHeader: false,
  // Docker: trace only the files the server needs into .next/standalone (see Dockerfile).
  output: "standalone",
  // Card statement PDFs: pdf.js is loaded at runtime from node_modules (which the
  // Dockerfile copies) instead of being bundled — see src/lib/pdf-text.ts.
  serverExternalPackages: ["unpdf", "tesseract.js"],
  // Alert capture OCR (src/lib/alert-ocr.ts): tesseract.js is external, and the files it
  // loads by path at runtime are not traced automatically — the Node worker script and
  // its whole package (the worker requires its parent folder and the wasm engine
  // through plain requires, whose closure the tracer does not reach), the wasm core
  // (tesseract.js-core), the feature detector that picks it, and the image/gzip
  // decoders the worker needs (bmp-js, idb-keyval, zlibjs — all of them also
  // dependencies of tesseract.js itself, direct here only so their files are included),
  // plus the vendored language models (ocr/traineddata, loaded from langPath).
  // `pnpm smoke` reads a screenshot through the standalone build and fails loudly if
  // any of this drifts.
  outputFileTracingIncludes: {
    // Client QR reader: the wasm binary is read from node_modules by this route.
    "/wasm/zxing_reader.wasm": [
      "./node_modules/zxing-wasm/dist/reader/zxing_reader.wasm",
    ],
    "/api/transactions/parse-alert": [
      "./node_modules/tesseract.js/**",
      "./node_modules/tesseract.js-core/**",
      "./node_modules/wasm-feature-detect/**",
      "./node_modules/bmp-js/**",
      "./node_modules/idb-keyval/**",
      "./node_modules/zlibjs/**",
      "./ocr/traineddata/**",
    ],
  },
  // Every `path.join(process.cwd(), …)` and dynamic fs call in src/ carries a
  // `/*turbopackIgnore: true*/` comment; without it the build warns "Encountered
  // unexpected file in NFT list". The upload routes still trace the project root
  // silently (outputFileTracingExcludes did not stop it), which is why the Dockerfile
  // copies server.js, .next, package.json and node_modules out of .next/standalone one
  // by one instead of the whole folder.
  // Other devices on the network may open the dev server (hot reload included):
  // this PC's LAN address and the phone's.
  allowedDevOrigins: ["192.168.2.35", "192.168.2.25"],
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  // Old Dutch route names — permanent redirects so bookmarks and the installed
  // PWA keep working after the rename to English routes.
  async redirects() {
    return [
      { source: "/schulden", destination: "/debts", permanent: true },
      { source: "/nettovermogen", destination: "/net-worth", permanent: true },
      { source: "/prognose", destination: "/forecast", permanent: true },
      // /savings was replaced by the unified /goals page (savings + expense goals).
      { source: "/savings", destination: "/goals", permanent: true },
    ];
  },
};

// Wires next-intl into the build. With no argument it looks for the request config at
// ./src/i18n/request.ts (the default location), which is where we placed it.
const withNextIntl = createNextIntlPlugin();

export default withNextIntl(nextConfig);
