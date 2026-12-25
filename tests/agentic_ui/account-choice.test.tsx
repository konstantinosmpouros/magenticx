// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "Which account?" on the sign-in page (`/login?choice=<id>`): an account is
 * already open at the provider (Oracle).
 *
 * Pinned: the panel names the open account, or says "the current account" when
 * the provider would not; each row answers once and hands the browser over;
 * closing it stays on the page when the sign-in began here and goes back through
 * the bridge when it began elsewhere; the page restores no session while the
 * question is open; an expired question closes by itself.
 */

const api = vi.hoisted(() => ({
  getAuthConfig: vi.fn(),
  beginSignIn: vi.fn(),
  restoreSessionWhenReachable: vi.fn(),
  getAccountChoice: vi.fn(),
  answerAccountChoice: vi.fn(),
}));
vi.mock("@/shared/lib/api", () => api);
// The night sky is a canvas animation; a stand-in keeps the DOM small.
vi.mock("@/features/auth/components/LoginSky", () => ({ LoginSky: () => <div data-testid="sky" /> }));

import Login from "@/pages/Login";
import { AccountChoiceSchema } from "@/shared/lib/schemas";

const ID = "c".repeat(43);
const OPEN = {
  label: "Oracle",
  brand: "oracle" as const,
  name: "Ada Min",
  email: "ada@example.com",
  startedHere: true,
};

function open(search = `?choice=${ID}`, props = {}) {
  window.history.replaceState({}, "", `/login${search}`);
  return render(
    <MemoryRouter initialEntries={["/login"]}>
      <Login {...props} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  api.getAuthConfig.mockResolvedValue({ providers: [], identityProvider: "entra" });
  api.restoreSessionWhenReachable.mockResolvedValue(null);
  api.getAccountChoice.mockResolvedValue(OPEN);
});

describe("the question", () => {
  it("names the open account and restores no session behind it", async () => {
    open();
    await screen.findByRole("dialog", { name: "Which Oracle account would you like to use?" });
    expect(api.getAccountChoice).toHaveBeenCalledWith(ID);
    expect(screen.getByRole("button", { name: /Ada Min.*ada@example\.com.*Open session/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Another account/ })).toBeTruthy();
    expect(api.restoreSessionWhenReachable).not.toHaveBeenCalled();
  });

  it("says the current account when the provider names nobody", async () => {
    api.getAccountChoice.mockResolvedValue({ ...OPEN, name: null, email: null });
    open();
    expect(await screen.findByRole("button", { name: /Continue with the current account/ })).toBeTruthy();
  });

  it.each([
    [/Ada Min/, "current"],
    [/Another account/, "other"],
  ])("answers once with %s", async (name, answer) => {
    open();
    const row = await screen.findByRole("button", { name });
    fireEvent.click(row);
    fireEvent.click(row);
    fireEvent.click(screen.getByRole("button", { name: /Close/ }));
    expect(api.answerAccountChoice.mock.calls).toEqual([[ID, answer]]);
    expect(row.getAttribute("aria-busy")).toBe("true");
    expect((row as HTMLButtonElement).disabled).toBe(true);
  });

  it("is never asked by the page behind the cookie notice", async () => {
    open(undefined, { decorative: true });
    await waitFor(() => expect(api.getAuthConfig).toHaveBeenCalled());
    expect(api.getAccountChoice).not.toHaveBeenCalled();
  });
});

describe("closing it", () => {
  it("stays on the page when the sign-in began here", async () => {
    open(`?add=1&choice=${ID}`);
    fireEvent.click(await screen.findByRole("button", { name: /Close/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.answerAccountChoice).not.toHaveBeenCalled();
    expect(window.location.search).toBe("?add=1");
  });

  it("goes back through the bridge when it began in the app or in Settings", async () => {
    api.getAccountChoice.mockResolvedValue({ ...OPEN, startedHere: false });
    open();
    fireEvent.click(await screen.findByRole("button", { name: /Close/ }));
    expect(api.answerAccountChoice).toHaveBeenCalledWith(ID, "cancel");
  });

  it("happens by itself when the question has expired, and the page restores as usual", async () => {
    api.getAccountChoice.mockRejectedValue(new Error("404"));
    open();
    await waitFor(() => expect(api.restoreSessionWhenReachable).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.location.search).toBe("");
  });

  it("happens when the browser comes back to a page that was already answered", async () => {
    open();
    fireEvent.click(await screen.findByRole("button", { name: /Ada Min/ }));
    act(() => {
      window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

it("tells the person to sign out at the provider when its session cannot be ended", async () => {
  open("?sso=open_session");
  expect((await screen.findByRole("alert")).textContent).toContain("Sign out there first");
});

it("reads an unclear answer as an unnamed account that was asked for elsewhere", () => {
  expect(AccountChoiceSchema.parse({ label: "Oracle", brand: "acme", name: " ", email: 3 })).toEqual({
    label: "Oracle",
    brand: null,
    name: null,
    email: null,
    startedHere: false,
  });
});
