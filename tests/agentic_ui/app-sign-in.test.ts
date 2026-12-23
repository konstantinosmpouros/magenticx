// @vitest-environment happy-dom
/**
 * The page a mobile sign-in ends on when the phone's browser keeps the address
 * (`public/app-sign-in.html` + `.js`): it opens our own app, by its package name, and
 * nothing else, and takes the one-time code out of the address bar.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PUBLIC = join(process.cwd(), "public");
const page = readFileSync(join(PUBLIC, "app-sign-in.html"), "utf8");
const script = readFileSync(join(PUBLIC, "app-sign-in.js"), "utf8");

function open(address: string, agent = "Mozilla/5.0 (Linux; Android 16) Chrome/140 Mobile") {
  vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(agent);
  document.body.innerHTML = page.slice(page.indexOf("<main>"), page.indexOf("</main>") + 7);
  window.history.replaceState(null, "", address);
  new Function(script)();
  return document.getElementById("open") as HTMLAnchorElement;
}

describe("the end of a mobile sign-in, in the browser", () => {
  beforeEach(() => window.history.replaceState(null, "", "/"));
  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState(null, "", "/");
  });

  it.each([
    ["/app/sign-in", "com.magenticx.app"],
    ["/app/preview/sign-in", "com.magenticx.app.preview"],
  ])("opens the app of %s by its package, with the code", (path, name) => {
    const link = open(`${path}?code=one-time`);
    expect(link.hidden).toBe(false);
    expect(link.getAttribute("href")).toBe(
      `intent://${window.location.host}${path}?code=one-time#Intent;scheme=https;package=${name};end`,
    );
    expect(window.location.search).toBe("");
  });

  it("has nothing to open on a computer, or without a sign-in behind it", () => {
    expect(open("/app/sign-in?code=one-time", "Mozilla/5.0 (Windows NT 10.0)").hidden).toBe(true);
    expect(open("/app/sign-in").hidden).toBe(true);
    expect(document.getElementById("status")?.textContent).toContain("Start the sign-in");
  });
});
