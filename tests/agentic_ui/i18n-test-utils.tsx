import { act, render, type RenderOptions, type RenderResult } from "@testing-library/react";
import type { ReactElement } from "react";

import { i18n } from "@/shared/lib/i18n";
import type { UiLanguage } from "@/shared/lib/types";

/**
 * Render in a chosen interface language (plan 54). `setup.ts` starts every
 * test in English with all catalogues bundled, and resets to English after
 * each test, so this only switches first. A plain `render` is English.
 */
export async function renderWithI18n(
  ui: ReactElement,
  { language = "en", ...options }: RenderOptions & { language?: UiLanguage } = {},
): Promise<RenderResult> {
  await act(async () => {
    await i18n.changeLanguage(language);
  });
  return render(ui, options);
}
