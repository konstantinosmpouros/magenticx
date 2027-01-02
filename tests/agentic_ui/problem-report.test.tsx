// @vitest-environment happy-dom
import { createEvent, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "Report a bug": the form in Help.
 *
 * Pinned: what is sent (trimmed words, the UI's own version, the browser, one
 * picture as base64) and that the form says so; a picture chosen, pasted,
 * dropped and removed; what is no picture is refused before it is sent; after
 * a failure the words are still there; too many names the minutes to wait.
 */

const { api } = vi.hoisted(() => ({ api: { reportProblem: vi.fn(), getUiVersion: vi.fn() } }));
vi.mock("@/shared/lib/api", () => api);

import ProblemReportDialog from "@/features/reporting/components/ProblemReportDialog";
import * as calls from "@/shared/lib/api/problems";
import { describeDevice } from "@/features/reporting/lib/device";
import { ApiError } from "@/shared/lib/http";

const AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const browserIs = (userAgent: string, platformVersion?: string, maxTouchPoints = 0) =>
  vi.stubGlobal("navigator", {
    userAgent,
    maxTouchPoints,
    userAgentData: platformVersion && { getHighEntropyValues: async () => ({ platformVersion }) },
  });

const picture = (over: { name?: string; type?: string; size?: number } = {}) => {
  const file = new File(["png"], over.name ?? "screen.png", { type: over.type ?? "image/png" });
  if (over.size) Object.defineProperty(file, "size", { value: over.size });
  return file;
};

const words = () => screen.getByLabelText<HTMLTextAreaElement>("What went wrong");
const send = () => screen.getByRole("button", { name: "Send" });
const choose = (file: File) =>
  fireEvent.change(document.querySelector("input[type=file]")!, { target: { files: [file] } });

const onClose = vi.fn();
const open = async () => {
  const view = render(<ProblemReportDialog open onClose={onClose} userId="u-1" />);
  await screen.findByText("Goes along by itself: magenticX v2.3.4, Chrome 143, Windows 11.");
  return view;
};

beforeEach(() => {
  api.reportProblem.mockReset().mockResolvedValue("p-1");
  api.getUiVersion.mockReset().mockResolvedValue("v2.3.4");
  onClose.mockReset();
  browserIs(AGENT, "15.0.0");
  return () => vi.unstubAllGlobals();
});

describe("the form", () => {
  it("sends the words with what it says goes along, and thanks", async () => {
    await open();
    expect(screen.getByText(/Nothing from your conversations goes with it/)).toBeTruthy();
    expect(document.activeElement).toBe(words());
    fireEvent.change(words(), { target: { value: "   " } });
    expect(send().hasAttribute("disabled")).toBe(true);
    fireEvent.change(words(), { target: { value: "  The list jumps.  " } });
    fireEvent.click(send());
    await screen.findByText("Thank you, we got it");
    expect(api.reportProblem).toHaveBeenCalledExactlyOnceWith("u-1", {
      words: "The list jumps.",
      version: "v2.3.4",
      device: "Chrome 143, Windows 11",
      picture: null,
    });
    fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("takes the focus once the menu it was opened from is gone", async () => {
    const menu = document.body.appendChild(document.createElement("button"));
    await open();
    menu.focus();
    expect(document.activeElement).toBe(menu);
    menu.blur();
    menu.remove();
    await waitFor(() => expect(document.activeElement).toBe(words()));
  });

  it("sends one picture, and can take it back", async () => {
    await open();
    fireEvent.change(words(), { target: { value: "Look" } });
    choose(picture());
    expect(screen.getByAltText("The picture you added")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove the picture" }));
    expect(screen.queryByAltText("The picture you added")).toBeNull();
    expect(document.activeElement).toBe(words());

    choose(picture({ name: "again.png" }));
    fireEvent.click(send());
    await waitFor(() => expect(api.reportProblem).toHaveBeenCalledOnce());
    expect(api.reportProblem.mock.calls[0][1].picture).toEqual({
      name: "again.png",
      mime: "image/png",
      data: btoa("png"),
    });
  });

  it("takes a pasted and a dropped picture, and leaves pasted words alone", async () => {
    await open();
    const pasted = createEvent.paste(words(), { clipboardData: { files: [picture({ name: "pasted.png" })] } });
    fireEvent(words(), pasted);
    expect(screen.getByText("pasted.png")).toBeTruthy();
    expect(pasted.defaultPrevented).toBe(true);
    const text = createEvent.paste(words(), { clipboardData: { files: [] } });
    fireEvent(words(), text);
    expect(text.defaultPrevented).toBe(false);
    fireEvent.drop(words(), { dataTransfer: { types: ["Files"], files: [picture({ name: "dropped.png" })] } });
    expect(screen.getByText("dropped.png")).toBeTruthy();
  });

  it.each([
    [picture({ name: "a.pdf", type: "application/pdf" }), /Choose a PNG, JPEG or WebP/],
    [picture({ size: 5 * 1024 * 1024 + 1 }), /too large/],
  ])("refuses what the bridge would refuse", async (file, notice) => {
    await open();
    choose(file);
    expect(screen.getByRole("alert").textContent).toMatch(notice);
    expect(screen.queryByAltText("The picture you added")).toBeNull();
  });

  it.each([
    [new TypeError("offline"), false, /could not be sent/],
    [new ApiError("x", { status: 500 }), true, /could not be sent/],
    [new ApiError("x", { status: 422 }), true, /could not be read/],
    [new ApiError("x", { status: 413 }), true, /too large/],
    [new ApiError("x", { status: 429, retryAfterSeconds: 61 }), false, /in 2 minutes/],
    [new ApiError("x", { status: 429, retryAfterSeconds: 5 }), false, /in 1 minute\./],
  ])("keeps the words when it is refused", async (error, withPicture, notice) => {
    api.reportProblem.mockRejectedValue(error);
    await open();
    fireEvent.change(words(), { target: { value: "Still here" } });
    if (withPicture) choose(picture());
    fireEvent.click(send());
    expect((await screen.findByRole("alert")).textContent).toMatch(notice);
    expect(words().value).toBe("Still here");
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(send().hasAttribute("disabled")).toBe(false);
  });

  it("is not closed or changed while it is sending, and keeps its words when closed by mistake", async () => {
    let done = (_id: string) => {};
    api.reportProblem.mockReturnValue(new Promise<string>((resolve) => (done = resolve)));
    const view = await open();
    fireEvent.change(words(), { target: { value: "Half written" } });
    view.rerender(<ProblemReportDialog open={false} onClose={onClose} userId="u-1" />);
    await waitFor(() => expect(screen.queryByLabelText("What went wrong")).toBeNull());
    view.rerender(<ProblemReportDialog open onClose={onClose} userId="u-1" />);
    expect(words().value).toBe("Half written");

    fireEvent.keyDown(words(), { key: "Enter", ctrlKey: true });
    await screen.findByRole("button", { name: "Sending..." });
    fireEvent.click(screen.getByRole("button", { name: "Close the bug form" }));
    expect(onClose).not.toHaveBeenCalled();
    expect(words().hasAttribute("disabled")).toBe(true);
    done("p-1");
    await screen.findByText("Thank you, we got it");
  });
});

describe("the calls", () => {
  it("go to the bridge's path, and a page instead of a version is none", async () => {
    const answers = [
      new Response(JSON.stringify({ id: "p-9" }), { status: 201 }),
      new Response("v2.3.4\n"),
      new Response("<!doctype html><html></html>"),
    ];
    const fetched = vi.fn(async (_path: string, _init: RequestInit) => answers.shift()!);
    vi.stubGlobal("fetch", fetched);
    try {
      const sent = { words: "w", version: "v", device: "d", picture: null };
      expect(await calls.reportProblem("u", sent)).toBe("p-9");
      expect(await calls.getUiVersion()).toBe("v2.3.4");
      expect(await calls.getUiVersion()).toBeNull();
      const [path, init] = fetched.mock.calls[0];
      expect([init.method, path]).toEqual(["POST", "/api/v1/problems/u"]);
      expect(JSON.parse(String(init.body))).toEqual({ ...sent, source: "web" });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("the browser and the system in plain words", () => {
  it.each([
    [AGENT, "10.0.0", 0, "Chrome 143, Windows 10"],
    [AGENT.replace("Chrome/143.0.0.0", "Chrome/143.0.0.0 Edg/142.0.0.0"), undefined, 0, "Edge 142, Windows"],
    ["Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0", undefined, 0, "Firefox 140, Linux"],
    ["Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36", "16.0.0", 5, "Chrome 143, Android 16"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1", undefined, 5, "Safari 18.1, iOS 18.1"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15", undefined, 0, "Safari 18.1, macOS"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15", undefined, 5, "Safari 18.1, iPadOS"],
    ["something else", undefined, 0, "Unknown browser, Unknown system"],
  ])("%s", async (agent, platform, touch, plain) => {
    browserIs(agent, platform, touch);
    expect(await describeDevice()).toBe(plain);
  });
});
