// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Language dialog (plan 54): Auto plus every shipped language, a search
 * that filters them, and a pick that switches at once, is remembered on the device and,
 * signed in, is saved to the account.
 */
vi.mock("@/shared/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/api")>()),
  setUiLanguage: vi.fn(),
}));

import { setUiLanguage } from "@/shared/lib/api";
import LanguageDialog from "@/features/settings/components/LanguageDialog";
import { UI_LANGUAGES } from "@/shared/lib/consts";
import { i18n } from "@/shared/lib/i18n";
import { UI_LANGUAGE_STORAGE_KEY } from "@/shared/lib/i18n/storage";
import { renderWithI18n } from "./i18n-test-utils";

const save = vi.mocked(setUiLanguage);

beforeEach(() => {
  save.mockReset();
  save.mockResolvedValue("el");
});

describe("LanguageDialog", () => {
  it("lists Auto and every language, each by its own name", () => {
    render(<LanguageDialog open onClose={() => {}} userId="u1" />);
    expect(screen.getByRole("dialog", { name: "Language" })).toBeInTheDocument();
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(UI_LANGUAGES.length + 1);
    expect(options[0]).toHaveTextContent("Auto (browser)");
    UI_LANGUAGES.forEach((language, at) => {
      expect(options[at + 1]).toHaveTextContent(language.nativeName);
    });
  });

  it("filters the list by any of a language's names", async () => {
    render(<LanguageDialog open onClose={() => {}} userId="u1" />);
    fireEvent.change(screen.getByPlaceholderText("Search languages…"), {
      target: { value: "greek" },
    });
    await waitFor(() => {
      const options = screen.getAllByRole("option");
      expect(options).toHaveLength(1);
      expect(options[0]).toHaveTextContent("Ελληνικά");
    });
  });

  it("switches, remembers and saves a pick", async () => {
    const onClose = vi.fn();
    render(<LanguageDialog open onClose={onClose} userId="u1" />);
    await act(async () => {
      fireEvent.click(screen.getByText("Ελληνικά"));
    });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(i18n.language).toBe("el");
    expect(document.documentElement.lang).toBe("el");
    expect(window.localStorage.getItem(UI_LANGUAGE_STORAGE_KEY)).toBe("el");
    expect(save).toHaveBeenCalledWith("u1", "el");
  });

  it("keeps a pick on the device only before sign-in", async () => {
    const onClose = vi.fn();
    render(<LanguageDialog open onClose={onClose} userId={null} />);
    await act(async () => {
      fireEvent.click(screen.getByText("Ελληνικά"));
    });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(i18n.language).toBe("el");
    expect(save).not.toHaveBeenCalled();
  });

  it("renders in Greek", async () => {
    await renderWithI18n(<LanguageDialog open onClose={() => {}} userId={null} />, {
      language: "el",
    });
    expect(screen.getByRole("dialog", { name: "Γλώσσα" })).toBeInTheDocument();
  });
});
