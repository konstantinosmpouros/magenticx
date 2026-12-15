import type { ReactNode } from "react";
import { DirectionProvider } from "@radix-ui/react-direction";
import { useTranslation } from "react-i18next";

/**
 * Hands the interface language's writing direction to every Radix primitive
 * (plan 54). Written here rather than taken from a registry because shadcn has
 * no direction component; it is Radix's own provider fed by i18next.
 * `<html dir>` is set by the i18n engine on every language change.
 */
export function UiDirectionProvider({ children }: { children: ReactNode }) {
  const { i18n } = useTranslation();
  return <DirectionProvider dir={i18n.dir()}>{children}</DirectionProvider>;
}
