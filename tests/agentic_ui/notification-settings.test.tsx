// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Settings → Notifications: a switch for each kind, and the phones
 * that are told.
 *
 * Pinned: the switch moves at once and goes back when the save fails; a phone
 * without a name still reads as something; a bridge without the feature (404)
 * and one not set up for it say so instead of offering a dead switch.
 */

const { api, toast } = vi.hoisted(() => ({
  api: { getNotificationSettings: vi.fn(), saveNotificationSettings: vi.fn() },
  toast: vi.fn(),
}));
vi.mock("@/shared/lib/api", () => api);
vi.mock("@/shared/hooks/use-toast", () => ({ toast, useToast: () => ({ toast, dismiss: vi.fn() }) }));

import NotificationsTab from "@/features/settings/components/profile_parts/NotificationsTab";
import { ApiError } from "@/shared/lib/http";

const SETTINGS = {
  available: true,
  answers: true,
  questions: true,
  schedules: true,
  workflows: false,
  agents: true,
  phones: [{ device: "Pixel 8", system: "Android 16" }, { device: null, system: null }],
};

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  toast.mockReset();
});

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } })}>
      <NotificationsTab userId="u-1" />
    </QueryClientProvider>,
  );

describe("Settings → Notifications", () => {
  it("lists the phones that are told", async () => {
    api.getNotificationSettings.mockResolvedValue(SETTINGS);
    show();
    const rows = within(await screen.findByRole("list", { name: "Phones that are notified" })).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("Pixel 8Android 16");
    expect(rows[1]).toHaveTextContent("Unknown device");
  });

  it("says how a phone joins when there is none", async () => {
    api.getNotificationSettings.mockResolvedValue({ ...SETTINGS, phones: [] });
    show();
    expect(await screen.findByText(/Sign in to the magenticX app/)).toBeInTheDocument();
  });

  it("saves the switch", async () => {
    api.getNotificationSettings.mockResolvedValue(SETTINGS);
    api.saveNotificationSettings.mockResolvedValue({ ...SETTINGS, answers: false });
    show();
    const toggle = await screen.findByRole("switch", { name: "Finished answers" });
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    await waitFor(() => expect(api.saveNotificationSettings).toHaveBeenCalledWith("u-1", { answers: false }));
    await waitFor(() => expect(toggle).not.toBeChecked());
  });

  it("has a switch for each kind", async () => {
    api.getNotificationSettings.mockResolvedValue(SETTINGS);
    show();
    const shown = await screen.findAllByRole("switch");
    expect(shown.map((box) => `${box.getAttribute("aria-label")}: ${box.getAttribute("aria-checked")}`)).toEqual([
      "Finished answers: true",
      "Questions and approvals: true",
      "Schedules: true",
      "Workflows: false",
      "Messages from your agents: true",
    ]);
  });

  it("saves the switch of what agents say, and says what that is", async () => {
    api.getNotificationSettings.mockResolvedValue(SETTINGS);
    api.saveNotificationSettings.mockResolvedValue({ ...SETTINGS, agents: false });
    show();
    fireEvent.click(await screen.findByRole("switch", { name: "Messages from your agents" }));
    await waitFor(() => expect(api.saveNotificationSettings).toHaveBeenCalledWith("u-1", { agents: false }));
    expect(screen.getByText(/while it works, in its own words/)).toBeInTheDocument();
  });

  it("puts the switch back when the save fails", async () => {
    api.getNotificationSettings.mockResolvedValue(SETTINGS);
    api.saveNotificationSettings.mockRejectedValue(new ApiError("no", { status: 500 }));
    show();
    const toggle = await screen.findByRole("switch", { name: "Finished answers" });
    fireEvent.click(toggle);
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(toggle).toBeChecked();
  });

  it.each([
    ["an older bridge", () => api.getNotificationSettings.mockRejectedValue(new ApiError("gone", { status: 404 }))],
    ["one not set up", () => api.getNotificationSettings.mockResolvedValue({ ...SETTINGS, available: false })],
  ])("offers no switch on %s", async (_name, arrange) => {
    arrange();
    show();
    expect(await screen.findByText("Notifications are not set up here yet.")).toBeInTheDocument();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("offers a retry when the settings cannot be read", async () => {
    api.getNotificationSettings.mockRejectedValue(new ApiError("down", { status: 503 }));
    show();
    fireEvent.click(await screen.findByRole("button", { name: /try again|retry/i }));
    await waitFor(() => expect(api.getNotificationSettings.mock.calls.length).toBeGreaterThan(2));
  });
});
