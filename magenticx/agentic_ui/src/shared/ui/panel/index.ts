/**
 * The one side-panel pattern ("Option A", plan 50 §3.3 / §6): every panel of
 * the app is built from these. See docs/development/frontend-architecture.md
 * § Panel pattern. Class names (INPUT, SMALL_BUTTON, BTN_*) are in
 * `@/shared/lib/consts/panel`.
 */
export {
  PanelHeader,
  PanelBody,
  PanelSection,
  Group,
  Row,
  PanelFooter,
  PanelColumns,
} from "./layout";
export { Stepper } from "./Stepper";
export { Wizard } from "./Wizard";
export { BottomSheet } from "./BottomSheet";
export { CenterPanel } from "./CenterPanel";
export { DockedPanel } from "./DockedPanel";
