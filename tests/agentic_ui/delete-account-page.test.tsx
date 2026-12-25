// @vitest-environment happy-dom
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, expect, it, vi } from "vitest";

import DeleteAccount from "@/pages/DeleteAccount";

/**
 * `/delete-account`, the public page Google Play links to: it must name the
 * app, show the steps, and say what goes, what stays and for how long.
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

it("names the app, lists the steps, and says what is kept and for how long", () => {
  render(
    <MemoryRouter>
      <DeleteAccount />
    </MemoryRouter>,
  );
  expect(
    screen.getByRole("heading", { name: "Delete your magenticX account" }),
  ).toBeTruthy();
  const steps = within(screen.getByRole("main")).getAllByRole("listitem");
  expect(steps).toHaveLength(5);
  expect(steps[0].textContent).toContain("agents.magenticx.com");
  expect(screen.getByText(/For 14 days nothing is deleted yet/)).toBeTruthy();
  expect(screen.getByText(/expire within 30 days/)).toBeTruthy();
});
