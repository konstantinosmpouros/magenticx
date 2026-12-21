// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Settings → Research (plan 06 P2, UI).
 *
 * Pinned:
 * - the API: GET / PUT `/v1/preferences/{user}/research`, the PUT with CSRF
 *   and the whole section, the answer read through its Zod contract (an
 *   unknown depth falls back to the default);
 * - the domain field's normalising (scheme, path, `www.` dropped) and its
 *   refusals (not a hostname, already there, the list full);
 * - the tab: which controls are enforced and which a hint, a domain added at
 *   once and replaced by the bridge's normalised answer, removing asks first,
 *   a refused save rolled back, the depth default saved.
 */
import { getResearchPreferences, updateResearchPreferences } from "@/shared/lib/api";
import { checkDomain, normaliseDomain } from "@/features/settings/lib/researchDomains";
import ResearchTab from "@/features/settings/components/profile_parts/ResearchTab";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  document.cookie = "mx_csrf=tok";
});
afterEach(() => vi.unstubAllGlobals());

const PREFS = {
  denyDomains: ["contentfarm.com"],
  allowDomains: [],
  preferPrimary: false,
  defaultDepth: "standard",
  defaultTemplate: "executive_summary",
};
const call = (index = 0) => ({ url: String(fetchMock.mock.calls[index][0]), init: fetchMock.mock.calls[index][1] ?? {} });

describe("research preferences API", () => {
  it("reads and saves the section, with CSRF on the save", async () => {
    fetchMock.mockResolvedValueOnce(json({ ...PREFS, defaultDepth: "bottomless" }));
    expect(await getResearchPreferences("u 1")).toEqual(PREFS);
    expect(call(0).url).toBe("/api/v1/preferences/u%201/research");

    fetchMock.mockResolvedValueOnce(json({ ...PREFS, denyDomains: ["contentfarm.com", "spam.io"] }));
    const saved = await updateResearchPreferences("u1", { ...PREFS, denyDomains: ["contentfarm.com", "www.Spam.io"] } as never);
    const { url, init } = call(1);
    expect(url).toBe("/api/v1/preferences/u1/research");
    expect(init.method).toBe("PUT");
    expect(new Headers(init.headers).get("X-CSRF-Token")).toBe("tok");
    expect(JSON.parse(String(init.body)).denyDomains).toEqual(["contentfarm.com", "www.Spam.io"]);
    expect(saved.denyDomains).toEqual(["contentfarm.com", "spam.io"]);
  });
});

describe("the domain field", () => {
  it("keeps the hostname only", () => {
    expect(normaliseDomain(" https://WWW.Example.com:443/path?q=1 ")).toBe("example.com");
    expect(normaliseDomain("user@news.example.org/")).toBe("news.example.org");
    expect(normaliseDomain("ελληνικά.gr")).toBe("ελληνικά.gr");
  });

  it("refuses what is not a hostname, a duplicate, and a full list", () => {
    expect(checkDomain("example.com", [])).toEqual({ ok: true, domain: "example.com" });
    expect(checkDomain("not a site", [])).toEqual({ ok: false, reason: "invalid" });
    expect(checkDomain("localhost", [])).toEqual({ ok: false, reason: "invalid" });
    expect(checkDomain("www.example.com", ["example.com"])).toEqual({ ok: false, reason: "duplicate" });
    const full = Array.from({ length: 200 }, (_, i) => `s${i}.com`);
    expect(checkDomain("new.com", full)).toEqual({ ok: false, reason: "full" });
  });
});

const renderTab = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ResearchTab userId="u1" />
    </QueryClientProvider>,
  );

describe("Settings → Research", () => {
  it("says which settings are enforced and which a hint", async () => {
    fetchMock.mockResolvedValueOnce(json(PREFS));
    renderTab();
    await screen.findByText("contentfarm.com");
    expect(screen.getAllByTestId("research-badge-enforced")).toHaveLength(2);
    expect(screen.getAllByTestId("research-badge-hint")).toHaveLength(1);
  });

  it("adds a domain at once, then shows the saved, normalised list", async () => {
    fetchMock.mockResolvedValueOnce(json(PREFS));
    renderTab();
    const deny = await screen.findByTestId("research-list-deny");
    fetchMock.mockResolvedValueOnce(json({ ...PREFS, denyDomains: ["contentfarm.com", "spam.io"] }));
    fireEvent.change(within(deny).getByRole("textbox"), { target: { value: "https://www.spam.io/x" } });
    await act(async () => fireEvent.click(within(deny).getByRole("button", { name: /Add a site/ })));
    await waitFor(() => expect(within(deny).getByText("spam.io")).toBeInTheDocument());
    expect(JSON.parse(String(call(1).init.body)).denyDomains).toEqual(["contentfarm.com", "spam.io"]);
    expect(within(deny).getByRole("textbox")).toHaveValue("");
  });

  it("says what is wrong with a domain, without saving", async () => {
    fetchMock.mockResolvedValueOnce(json(PREFS));
    renderTab();
    const deny = await screen.findByTestId("research-list-deny");
    fireEvent.change(within(deny).getByRole("textbox"), { target: { value: "contentfarm.com" } });
    fireEvent.click(within(deny).getByRole("button", { name: /Add a site/ }));
    expect(within(deny).getByRole("alert")).toHaveTextContent("It is already on the list.");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("asks before removing a domain, and rolls back when the save is refused", async () => {
    fetchMock.mockResolvedValueOnce(json(PREFS));
    renderTab();
    const deny = await screen.findByTestId("research-list-deny");
    fireEvent.click(within(deny).getByRole("button", { name: "Remove contentfarm.com" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Remove contentfarm.com?");
    fetchMock.mockResolvedValueOnce(json({ detail: "nope" }, 500));
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Remove" })));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(call(1).init.method).toBe("PUT");
    // Refused: the domain is back.
    await waitFor(() => expect(within(deny).getByText("contentfarm.com")).toBeInTheDocument());
  });

  it("saves the default depth", async () => {
    fetchMock.mockResolvedValueOnce(json(PREFS));
    renderTab();
    await screen.findByText("contentfarm.com");
    fetchMock.mockResolvedValueOnce(json({ ...PREFS, defaultDepth: "deep" }));
    await act(async () => fireEvent.click(screen.getByRole("radio", { name: "Deep" })));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(JSON.parse(String(call(1).init.body)).defaultDepth).toBe("deep");
  });
});
