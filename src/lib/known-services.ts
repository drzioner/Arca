// Services anyone can recognise by the name a card statement prints, with the default
// category (its configKey) each one belongs to. Only a suggestion: it ranks below the
// household's own rules and history.
const SERVICES: readonly (readonly [RegExp, string])[] = [
  [/\b(kiro|anthropic|claude|openai|chatgpt|opencode|cursor|copilot|github|gitlab|jetbrains|vercel|netlify|cloudflare|digitalocean|hetzner|aws|amazon web services|figma|notion|dropbox)\b/i, "Apps & Software"],
  [/\bgoogle one\b|\bicloud\b|\bproton\b/i, "Cloud storage"],
  [/netflix|spotify|disney|hbo|\bmax\.com|prime video|youtube ?premium|crunchyroll/i, "Streaming Services"],
  [/\bnintendo\b|\bplaystation\b|\bxbox\b|steam ?(games|purchase|powered)|\bepic games\b/i, "Gaming"],
  [/\buber ?eats\b|\brappi\b(?! ?pay)|\bdidi ?food\b|\bifood\b/i, "Food Delivery"],
  [/(\buber\b|pending\.uber|\bubr\*|\bdidi\b|\bcabify\b|\bindrive\b)(?!.*\b(cash|card|pay)\b)/i, "Taxi & ride apps"],
  [/smart ?fit|bodytech/i, "Sport"],
];

export function knownServiceCategory(text: string): string | null {
  return SERVICES.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}
