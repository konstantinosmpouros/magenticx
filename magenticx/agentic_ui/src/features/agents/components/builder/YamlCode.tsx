import { useMemo } from "react";

import { CodeView } from "@/shared/ui/code-view";
import { tokenizeYaml } from "@/features/agents/lib/yamlHighlight";

/** A read-only YAML block in the theme's colours (lib/yamlHighlight), with line numbers. */
export function YamlCode({
  text,
  className,
  label = "agent.yaml",
}: {
  text: string;
  className?: string;
  label?: string;
}) {
  const lines = useMemo(() => tokenizeYaml(text), [text]);
  return <CodeView lines={lines} label={label} className={className} />;
}
