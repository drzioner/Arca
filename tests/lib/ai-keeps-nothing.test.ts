import { describe, expect, it } from "vitest";
import { keepsNothing } from "@/lib/ai-provider";

const settings = (provider: "opencode" | "local" | "gemini", baseUrl: string, model = "hy4-flash") =>
  ({
  provider,
  local: { baseUrl, model: "m", visionModel: null, apiKey: null },
  opencode: { apiKey: "k", model },
  }) as unknown as Parameters<typeof keepsNothing>[0];

describe("keepsNothing", () => {
  it("accepts your own server and zero-retention models only", () => {
    expect(keepsNothing(settings("local", "http://192.168.1.10:11434"))).toBe(true);
    expect(keepsNothing(settings("opencode", ""))).toBe(true);
    expect(keepsNothing(settings("local", "https://api.example.com/v1"))).toBe(false);
    expect(keepsNothing(settings("opencode", "", "some-other-model"))).toBe(false);
    expect(keepsNothing(settings("gemini", ""))).toBe(false);
  });
});
