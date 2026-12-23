import { beforeEach, describe, expect, it } from "vitest";
import {
  LOGIN_WINDOW_MS,
  MAX_FAILURES_PER_EMAIL,
  MAX_TRACKED_EMAILS,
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

  it("never refuses an email for the failures of others", () => {
    for (let i = 0; i < MAX_TRACKED_EMAILS + 50; i++) expect(takeLoginAttempt(`${i}@example.test`, START)).toBe(true);
    fail("home@example.test", MAX_FAILURES_PER_EMAIL);
  });

  it("remembers a bounded number of emails", () => {
    for (let i = 0; i < MAX_TRACKED_EMAILS + 50; i++) takeLoginAttempt(`${i}@example.test`, START);
    expect(trackedEmails()).toBe(MAX_TRACKED_EMAILS);
    takeLoginAttempt("late@example.test", START + LOGIN_WINDOW_MS);
    expect(trackedEmails()).toBe(1);
  });

  it("does not forget a stopped email in a flood of new ones", () => {
    fail("stopped@example.test", MAX_FAILURES_PER_EMAIL);
    for (let i = 0; i < MAX_TRACKED_EMAILS * 2; i++) takeLoginAttempt(`${i}@example.test`, START);
    expect(takeLoginAttempt("stopped@example.test", START)).toBe(false);
  });

  it("forgets the oldest when every email it remembers is stopped", () => {
    for (let i = 0; i < MAX_TRACKED_EMAILS; i++) {
      for (let n = 0; n < MAX_FAILURES_PER_EMAIL; n++) takeLoginAttempt(`${i}@example.test`, START);
    }
    fail("new@example.test", 1);
    expect(trackedEmails()).toBe(MAX_TRACKED_EMAILS);
    expect(takeLoginAttempt("1@example.test", START)).toBe(false);
    expect(takeLoginAttempt("0@example.test", START)).toBe(true);
  });
});
