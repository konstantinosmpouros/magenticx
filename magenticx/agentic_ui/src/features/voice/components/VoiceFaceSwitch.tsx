import { AudioLines, PawPrint } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { VoiceFace } from "@/features/voice/lib/voiceFaceStorage";
import { Segmented } from "@/shared/ui/segmented";

type VoiceFaceSwitchProps = { face: VoiceFace; onChange: (face: VoiceFace) => void };

/**
 * Voice or Avatar: what the user sees while they talk. The session, the
 * microphone and the conversation go on; only the picture changes.
 */
export function VoiceFaceSwitch({ face, onChange }: VoiceFaceSwitchProps) {
  const { t } = useTranslation("voice");
  return (
    <div className="pointer-events-auto mx-auto w-60 rounded-xl bg-background/85 shadow-soft backdrop-blur-md">
      <Segmented<VoiceFace>
        ariaLabel={t("face.label")}
        value={face}
        onChange={onChange}
        options={[
          { id: "voice", label: t("face.voice"), icon: <AudioLines size={15} /> },
          { id: "avatar", label: t("face.avatar"), icon: <PawPrint size={15} /> },
        ]}
      />
    </div>
  );
}
