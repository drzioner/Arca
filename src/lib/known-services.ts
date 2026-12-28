// Services anyone can recognise by the name a card statement prints, with the default
// category (its configKey) each one belongs to. Only a suggestion: it ranks below the
// household's own rules and history.
const SERVICES: readonly (readonly [RegExp, string])[] = [
  [/\b(kiro|anthropic|claude|openai|chatgpt|opencode|cursor|copilot|github|gitlab|jetbrains|vercel|netlify|cloudflare|digitalocean|hetzner|aws|amazon web services|figma|notion)\b/i, "Apps & Software"],
  [/google one|icloud|dropbox|proton/i, "Cloud storage"],
  [/netflix|spotify|disney|hbo|\bmax\.com|prime video|youtube ?premium|crunchyroll/i, "Streaming Services"],
  [/nintendo|playstation|xbox|steam|epic games/i, "Gaming"],
  [/uber ?eats|rappi|didi ?food|ifood/i, "Food Delivery"],
  [/\buber\b|pending\.uber|\bubr\*|\bdidi\b|cabify|indrive/i, "Taxi & ride apps"],
  [/smart ?fit|bodytech/i, "Sport"],
];

export function knownServiceCategory(text: string): string | null {
  return SERVICES.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}
