import { beforeEach, describe, expect, it } from "vitest";
import {
  LOGIN_WINDOW_MS,
  MAX_FAILURES_OVERALL,
  MAX_FAILURES_PER_EMAIL,
  clearLoginAttempts,
  resetLoginAttempts,
  takeLoginAttempt,
  trackedEmails,
} from "@/lib/login-attempts";

const START = 1_800_000_000_000;

function fail(email: string, times: number, now = START) {
  for (let i = 0; i < times; i++) expect(takeLoginAttempt(email, now)).toBe(true);
}

beforeEach(() => resetLoginAttempts());

describe("login attempts", () => {
  it("stops an email after the limit and leaves the others alone", () => {
    fail("a@example.test", MAX_FAILURES_PER_EMAIL);
    expect(takeLoginAttempt("a@example.test", START)).toBe(false);
    expect(takeLoginAttempt("b@example.test", START)).toBe(true);
  });

  it("opens again when the window is over, and being refused does not extend it", () => {
    fail("a@example.test", MAX_FAILURES_PER_EMAIL);
    expect(takeLoginAttempt("a@example.test", START + LOGIN_WINDOW_MS - 1)).toBe(false);
    expect(takeLoginAttempt("a@example.test", START + LOGIN_WINDOW_MS)).toBe(true);
  });

  it("forgets an email's failures once it signs in", () => {
    fail("a@example.test", MAX_FAILURES_PER_EMAIL - 1);
    clearLoginAttempts("a@example.test");
    fail("a@example.test", MAX_FAILURES_PER_EMAIL);
    expect(takeLoginAttempt("a@example.test", START)).toBe(false);
  });

  it("stops everyone at the overall limit, which also bounds what it remembers", () => {
    for (let i = 0; i < MAX_FAILURES_OVERALL; i++) expect(takeLoginAttempt(`${i}@example.test`, START)).toBe(true);
    for (let i = 0; i < 1000; i++) expect(takeLoginAttempt(`more-${i}@example.test`, START)).toBe(false);
    expect(trackedEmails()).toBe(MAX_FAILURES_OVERALL);
    expect(takeLoginAttempt("late@example.test", START + LOGIN_WINDOW_MS)).toBe(true);
    expect(trackedEmails()).toBe(1);
  });
});
