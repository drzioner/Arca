/**
 * Where to go after signing in, from a value the visitor controls (?next=…): a path of
 * this app, or the home page for anything a browser could read as another address:
 * "https://…", "//host", "/\host", or one of those behind a tab, a newline or "/./".
 */
export function safeNextPath(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/")) return "/";
  // Browsers drop control characters from an address and read "\" as "/".
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return "/";
  const base = "http://arca.invalid";
  if (!URL.canParse(value, base)) return "/";
  const url = new URL(value, base);
  if (url.origin !== base || url.pathname.startsWith("//")) return "/";
  return value;
}
