// @vitest-environment happy-dom
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, describe, expect, it, vi } from "vitest";

import CookiePolicy from "@/pages/CookiePolicy";

/**
 * The Cookie Policy (`/cookies`): it lists the bridge's five session cookies
 * and the browser-storage keys, each with what it is for and how long it lasts.
 * If a cookie is renamed or added in `core/auth/session.py`, this page (and
 * this test) must follow.
 */

beforeAll(() => {
  // The legal page's scroll-spy needs an IntersectionObserver, which happy-dom lacks.
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

describe("Cookie Policy", () => {
  it("lists every session cookie the bridge sets, with a purpose and a lifetime", () => {
    render(
      <MemoryRouter>
        <CookiePolicy />
      </MemoryRouter>,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Cookie Policy" })).toBeTruthy();
    const [cookies] = screen.getAllByRole("table");
    for (const name of [
      "__Host-mx_session",
      "__Host-mx_refresh",
      "__Host-mx_csrf",
      "__Host-mx_device",
      "__Host-mx_oidc",
    ]) {
      const row = within(cookies).getByText(name).closest("tr") as HTMLElement;
      expect(row.querySelectorAll("td")).toHaveLength(3);
    }
    expect(within(cookies).getByText("8 hours")).toBeTruthy();
  });

  it("lists the browser-storage keys apart from the cookies", () => {
    render(
      <MemoryRouter>
        <CookiePolicy />
      </MemoryRouter>,
    );
    const tables = screen.getAllByRole("table");
    expect(tables).toHaveLength(2);
    expect(within(tables[1]).getByText("mx_cookie_consent")).toBeTruthy();
    expect(within(tables[1]).getByText("mx_auth_session")).toBeTruthy();
  });
});
