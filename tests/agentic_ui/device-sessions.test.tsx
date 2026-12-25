// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Settings → Security → Your devices: where the account is signed in.
 *
 * Pinned: one row per device with what it is and when it was last active; the
 * current one says so and has no button; signing another out asks first, then
 * removes only that row; a failure keeps it; a device already gone (404) counts
 * as done; missing names read as plain words; the card hides on a bridge
 * without the feature and offers a retry when the list can't be read.
 */

const { api, toast } = vi.hoisted(() => ({
  api: { getDeviceSessions: vi.fn(), signOutDevice: vi.fn() },
  toast: vi.fn(),
}));
vi.mock("@/shared/lib/api", () => api);
vi.mock("@/shared/hooks/use-toast", () => ({
  toast,
  useToast: () => ({ toast, dismiss: vi.fn() }),
}));

import { DevicesCard } from "@/features/settings/components/profile_parts/DevicesCard";
import { isPhoneSession } from "@/features/settings/lib/deviceSessions";
import { signOutDevice } from "@/shared/lib/api/auth";
import { ApiError } from "@/shared/lib/http";
import { DeviceSessionsSchema } from "@/shared/lib/schemas";
import type { DeviceSession, DeviceSessions } from "@/shared/lib/types";

const session = (over: Partial<DeviceSession>): DeviceSession => ({
  id: "s-1",
  kind: "web",
  device: null,
  system: "Windows",
  browser: "Chrome",
  current: false,
  createdAt: "2026-12-01T12:00:00Z",
  lastSeenAt: "2026-12-20T12:00:00Z",
  ...over,
});

const LIST: DeviceSessions = {
  sessions: [
    session({ id: "s-1", current: true }),
    session({ id: "s-2", kind: "app", device: "Pixel 8", system: "Android 16", browser: null }),
    session({ id: "s-3", browser: "Safari", system: "macOS" }),
  ],
};

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  toast.mockReset();
});

const renderCard = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DevicesCard userId="u-1" />
    </QueryClientProvider>,
  );

const findRows = async () =>
  within(await screen.findByRole("list", { name: "Your devices" })).getAllByRole("listitem");

/** Opens the confirmation for the Pixel and confirms it. */
const signOutPixel = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "Log out magenticX app · Pixel 8" }));
  expect(api.signOutDevice).not.toHaveBeenCalled();
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("Log out magenticX app · Pixel 8?")).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole("button", { name: "Log out" }));
  await waitFor(() => expect(api.signOutDevice).toHaveBeenCalledWith("s-2"));
};

describe("contract", () => {
  it("skips rows without an id and reads missing or bad values as unknown", () => {
    const parsed = DeviceSessionsSchema.parse({
      sessions: [
        { kind: "web", browser: "Chrome" },
        { id: "s-1", kind: "tv", device: "", system: 4, browser: " Firefox ", createdAt: "nope" },
      ],
    });
    expect(parsed.sessions).toEqual([
      {
        id: "s-1",
        kind: "web",
        device: null,
        system: null,
        browser: "Firefox",
        current: false,
        createdAt: null,
        lastSeenAt: null,
      },
    ]);
    expect(DeviceSessionsSchema.parse({}).sessions).toEqual([]);
  });

  it("tells a phone from a computer", () => {
    expect(isPhoneSession({ kind: "app", system: null })).toBe(true);
    expect(isPhoneSession({ kind: "web", system: "Android 16" })).toBe(true);
    expect(isPhoneSession({ kind: "web", system: "iPhone" })).toBe(true);
    expect(isPhoneSession({ kind: "web", system: "macOS" })).toBe(false);
    expect(isPhoneSession({ kind: "web", system: null })).toBe(false);
  });
});

describe("the sign-out request", () => {
  afterEach(() => vi.unstubAllGlobals());

  // The card's tests mock the barrel; this one is the real call.
  const respond = (status: number) => {
    const fetchMock = vi.fn(async () => new Response(status === 204 ? null : "{}", { status }));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };

  it("treats a device that is already gone as done, and a refusal as a failure", async () => {
    const gone = respond(404);
    await expect(signOutDevice("s-2")).resolves.toBeUndefined();
    const [url, init] = gone.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/v1\/auth\/sessions\/s-2$/);
    expect(init.method).toBe("DELETE");

    respond(409);
    await expect(signOutDevice("s-1")).rejects.toMatchObject({ status: 409 });
  });
});

describe("Settings → Security: your devices", () => {
  it("lists every device; the current one says so and has no button", async () => {
    api.getDeviceSessions.mockResolvedValue(LIST);
    renderCard();
    const rows = await findRows();
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByText("Chrome on Windows")).toBeInTheDocument();
    expect(within(rows[0]).getByText(/^This device · Signed in .*2026$/)).toBeInTheDocument();
    expect(within(rows[0]).queryByRole("button")).toBeNull();
    expect(rows[0].querySelector(".lucide-monitor")).not.toBeNull();
    expect(within(rows[1]).getByText("magenticX app · Pixel 8")).toBeInTheDocument();
    expect(within(rows[1]).getByText(/^Last active .*2026 · Signed in .*2026$/)).toBeInTheDocument();
    expect(rows[1].querySelector(".lucide-smartphone")).not.toBeNull();
    expect(within(rows[2]).getByRole("button", { name: "Log out Safari on macOS" })).toBeInTheDocument();
  });

  it("signs one device out after the confirmation and removes only its row", async () => {
    // The refresh never answers: the row must leave without waiting for it.
    api.getDeviceSessions.mockResolvedValueOnce(LIST).mockReturnValue(new Promise(() => {}));
    api.signOutDevice.mockResolvedValue(undefined);
    renderCard();
    await signOutPixel();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(toast).toHaveBeenCalledWith({ title: "Device logged out" });
    expect(await findRows()).toHaveLength(2);
    expect(screen.queryByText("magenticX app · Pixel 8")).toBeNull();
    // The list is asked again.
    expect(api.getDeviceSessions).toHaveBeenCalledTimes(2);
  });

  it("keeps the device and the confirmation when signing out fails", async () => {
    api.getDeviceSessions.mockResolvedValue(LIST);
    api.signOutDevice.mockRejectedValue(new ApiError("Service unavailable", { status: 503 }));
    renderCard();
    await signOutPixel();
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({
        title: "Could not log out the device",
        description: "Service unavailable",
        variant: "destructive",
      }),
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("magenticX app · Pixel 8")).toBeInTheDocument();
    expect(api.getDeviceSessions).toHaveBeenCalledTimes(1);
  });

  it("names what it doesn't know in plain words", async () => {
    api.getDeviceSessions.mockResolvedValue({
      sessions: [
        session({ id: "a", browser: null }),
        session({ id: "b", system: null }),
        session({ id: "c", browser: null, system: null, lastSeenAt: null, createdAt: null }),
        session({ id: "d", kind: "app", browser: null, system: "iPhone" }),
        session({ id: "e", kind: "app", browser: null, system: null }),
      ],
    });
    renderCard();
    const titles = (await findRows()).map((row) => row.querySelector("[title]")?.textContent);
    expect(titles).toEqual([
      "Unknown browser on Windows",
      "Chrome on an unknown device",
      "Unknown device",
      "magenticX app · iPhone",
      "magenticX app · Unknown device",
    ]);
  });

  it("stays hidden on a bridge without the feature", async () => {
    api.getDeviceSessions.mockRejectedValue(new ApiError("Not Found", { status: 404 }));
    const { container } = renderCard();
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it("offers a retry when the list can't be read", async () => {
    // The hook tries twice on its own before it shows the error.
    const boom = new ApiError("boom", { status: 500 });
    api.getDeviceSessions.mockRejectedValueOnce(boom).mockRejectedValueOnce(boom).mockResolvedValue(LIST);
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }, { timeout: 4000 }));
    expect(await findRows()).toHaveLength(3);
  });
});
