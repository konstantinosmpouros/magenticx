// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

import { rememberReturnTo, takeReturnTo } from "@/shared/lib/returnTo";

/** The page opened while signed out comes back once, after the sign-in. */
describe("returnTo", () => {
  beforeEach(() => window.sessionStorage.clear());

  it("gives the page back once", () => {
    rememberReturnTo("/workflows/w1/runs/r1");
    expect(takeReturnTo()).toBe("/workflows/w1/runs/r1");
    // The new chat itself is home, unless the link prepared it.
    rememberReturnTo("/?prompt=Hi");
    expect(takeReturnTo()).toBe("/?prompt=Hi");
    expect(takeReturnTo()).toBeNull();
  });

  it("keeps the page over the login page's own visits", () => {
    rememberReturnTo("/c/1");
    rememberReturnTo("/login");
    rememberReturnTo("/");
    expect(takeReturnTo()).toBe("/c/1");
  });

  it("goes home without storage", () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(takeReturnTo()).toBeNull();
    get.mockRestore();
  });
});
