import * as React from "react";
import { Loader2, Pin, PinOff } from "lucide-react";

import { SMALL_BUTTON } from "@/shared/lib/consts/panel";
import { Group, PanelSection, Row } from "@/shared/ui/panel";
import type { StepWizardTest } from "@/shared/lib/types";
import { pinSizeError } from "@/features/workflows/lib/testRun";
import { fieldDomId } from "@/features/workflows/lib/builder/ids";
import { PinnedChip } from "../../../workflow_parts/TestBadges";
import { JsonField } from "../JsonField";

/**
 * A pinned output typed by hand (plan 50 D7): any JSON, at most 64 KiB
 * (`pinSizeError`; the bridge checks again). **Pin** stores it — test runs
 * then use it instead of running the step; live runs never do — and
 * **Unpin** removes the pin. Shown only for a kind that can be pinned.
 */
export function StepPinEditor({ nodeId, test }: { nodeId: string; test: StepWizardTest }) {
  const { pin } = test;
  const [value, setValue] = React.useState<unknown>(() => (pin ? pin.output : {}));
  const [valid, setValid] = React.useState(true);
  const [message, setMessage] = React.useState<string | null>(null);
  // A pin set elsewhere (the Test step, the canvas menu) replaces what is typed.
  const [shown, setShown] = React.useState(pin?.updatedAt ?? null);
  if ((pin?.updatedAt ?? null) !== shown) {
    setShown(pin?.updatedAt ?? null);
    if (pin) setValue(pin.output);
  }
  const id = fieldDomId(nodeId, "pin");

  const save = async () => {
    setMessage(null);
    setMessage(await test.onPin(value, null));
  };
  const remove = async () => {
    setMessage(null);
    setMessage(await test.onUnpin());
  };

  return (
    <PanelSection
      label="Pinned output"
      description="Test runs use it instead of running this step. Live runs never do."
      action={pin ? <PinnedChip /> : undefined}
    >
      <Group>
        <Row stack title="Output to use" description="Any JSON, up to 64 KiB.">
          <JsonField
            key={shown ?? "new"}
            id={id}
            value={value}
            onChange={(next) => {
              setValue(next);
              setMessage(null);
            }}
            required
            check={pinSizeError}
            onValidity={setValid}
            rows={6}
            placeholder='{ "text": "…" }'
            label="Pinned output (JSON)"
          />
          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            {pin ? (
              <button type="button" onClick={() => void remove()} disabled={test.pinBusy} className={SMALL_BUTTON}>
                <PinOff className="h-3.5 w-3.5" aria-hidden />
                Unpin
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => void save()}
              disabled={!valid || test.pinBusy}
              className={SMALL_BUTTON}
            >
              {test.pinBusy ? (
                <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden />
              ) : (
                <Pin className="h-3.5 w-3.5" aria-hidden />
              )}
              {pin ? "Save pin" : "Pin this output"}
            </button>
          </div>
          {message ? (
            <p role="alert" className="text-xs text-destructive">
              {message}
            </p>
          ) : null}
        </Row>
      </Group>
    </PanelSection>
  );
}
