// @vitest-environment happy-dom
/**
 * Links in an answer to the app's own pages (`shared/lib/appLinks.ts`): which
 * they are, that they open here through the real renderer, and that Settings
 * opens as a panel.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("katex/dist/katex.min.css", () => ({}));

import SettingsLink from "@/pages/SettingsLink";
import { isAppLink, SETTINGS_ROUTE, settingsSectionOf } from "@/shared/lib/appLinks";
import { OPEN_SETTINGS_EVENT } from "@/shared/lib/consts";
import { Response } from "@/shared/ui/ai-elements/response";

const opened = vi.fn();
const shell = (event: Event) => {
  event.preventDefault();
  opened((event as CustomEvent<{ tab: string }>).detail.tab);
};
afterEach(() => {
  window.removeEventListener(OPEN_SETTINGS_EVENT, shell);
  opened.mockReset();
});

const Where = () => {
  const { pathname, search } = useLocation();
  return <output>{pathname + search}</output>;
};
const answer = (markdown: string) =>
  render(
    <MemoryRouter initialEntries={["/c/1"]}>
      <Where />
      <Response>{markdown}</Response>
    </MemoryRouter>,
  );
const place = () => screen.getByRole("status").textContent;

describe("which links are the app's", () => {
  it.each(["/plugins", "/plugins/mcp/gmail", "/automations?view=workflows", "/agents/new", "/settings/providers", "/c/1#m2",
    "/?prompt=Plan%20my%20week", "/?agent=Omni-Agent&prompt=Hi"])(
    "%s opens here", (href) => expect(isAppLink(href)).toBe(true));
  it.each(["//evil.com/plugins", "/\\evil.com", "/plugins\\..\\x", "/pluginsx", "/", "/?next=x", "/?prompt=a b", "/docs/guide/agents", "/login", "/api/v1/x",
    "https://example.com/plugins", "javascript:alert(1)", "", undefined])(
    "%s does not", (href) => expect(isAppLink(href)).toBe(false));
  it("reads the Settings section", () => {
    expect(settingsSectionOf("/settings/data-controls")).toBe("data-controls");
    expect(settingsSectionOf("/plugins")).toBeNull();
  });
});

describe("in an answer", () => {
  it("opens the page in the app, and a website in a new tab", async () => {
    answer("Open [Connectors](/plugins?kind=skill) or [the site](https://example.com/x).");
    const link = await screen.findByRole("link", { name: "Connectors" });
    expect(link.getAttribute("target")).toBeNull();
    expect(screen.getByRole("link", { name: "the site" }).getAttribute("target")).toBe("_blank");
    fireEvent.click(link);
    expect(place()).toBe("/plugins?kind=skill");
  });

  it("opens a page of the documentation in a new tab", async () => {
    answer("Read [Approvals](/docs/guide/approvals#the-four-modes) or [no page](/docs/../login).");
    const link = await screen.findByRole("link", { name: "Approvals" });
    expect([link.getAttribute("href"), link.getAttribute("target")]).toEqual(["/docs/guide/approvals#the-four-modes", "_blank"]);
    expect(screen.queryByRole("link", { name: "no page" })).toBeNull();
  });

  it("opens Settings over the chat, or goes there where no shell answers", async () => {
    window.addEventListener(OPEN_SETTINGS_EVENT, shell);
    answer("[Providers](/settings/providers)");
    const link = await screen.findByRole("link", { name: "Providers" });
    fireEvent.click(link);
    expect(opened).toHaveBeenCalledWith("providers");
    expect(place()).toBe("/c/1");
    window.removeEventListener(OPEN_SETTINGS_EVENT, shell);
    fireEvent.click(link);
    expect(place()).toBe("/settings/providers");
  });
});

describe("while a link is being written", () => {
  const written = async (markdown: string, streaming = true) => {
    const { container, unmount } = render(<MemoryRouter><Response streaming={streaming}>{markdown}</Response></MemoryRouter>);
    await screen.findByText(/See/);
    const shown = { text: container.textContent, links: screen.queryAllByRole("link").length };
    unmount();
    return shown;
  };

  it.each(["/schedules/8538cbbc", "https://example.com/news"])("shows its text alone until %s is whole", async (href) => {
    const link = `[AI news](${href})`;
    for (let end = "[AI news".length; end < link.length; end += 1) {
      expect(await written(`See ${link.slice(0, end)}`)).toEqual({ text: "See AI news", links: 0 });
    }
    expect(await written(`See ${link}`)).toEqual({ text: "See AI news", links: 1 });
  });

  it("is as plain when the answer stopped there", async () => {
    expect(await written("See [AI news](/sched", false)).toEqual({ text: "See AI news", links: 0 });
  });

  it.each(["javascript:alert(1)", "/login", "streamdown:other"])("still blocks %s once it is whole, also while the rest arrives", async (href) => {
    for (const streaming of [true, false]) {
      const shown = await written(`See [here](${href}) and [more`, streaming);
      expect(shown.text).toContain("here [blocked]");
      expect(shown.links).toBe(0);
    }
  });
});

it("a Settings address opened on its own goes to the chat with the panel open", () => {
  window.addEventListener(OPEN_SETTINGS_EVENT, shell);
  render(
    <MemoryRouter initialEntries={["/settings/voice"]}>
      <Where />
      <Routes>
        <Route path={SETTINGS_ROUTE} element={<SettingsLink />} />
        <Route path="/" element={null} />
      </Routes>
    </MemoryRouter>,
  );
  expect(place()).toBe("/");
  expect(opened).toHaveBeenCalledWith("voice");
});

it("raw HTML that names the element gets no link it may not have", async () => {
  answer('<mx-app-link href="https://evil.com">here</mx-app-link> and [there](/login)');
  await screen.findByText(/^here/);
  expect(screen.queryByRole("link")).toBeNull();
});
