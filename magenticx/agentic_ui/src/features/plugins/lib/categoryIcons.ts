import {
  Activity,
  AudioLines,
  BookOpen,
  Box,
  Briefcase,
  ChartColumn,
  Clapperboard,
  Code2,
  Globe,
  Image,
  Mail,
  MapPinned,
  PenLine,
  Wallet,
  Workflow,
  type LucideIcon,
} from "lucide-react";

import type { McpCatalogueCategory } from "@/shared/lib/types";

/** Each MCP category's mark (migration 0076): on a card's category line and the server page's chip. */
export const CATEGORY_ICON: Record<McpCatalogueCategory, LucideIcon> = {
  docs: BookOpen,
  search: Globe,
  dev: Code2,
  data: ChartColumn,
  observability: Activity,
  productivity: Briefcase,
  comms: Mail,
  content: PenLine,
  image: Image,
  video: Clapperboard,
  audio: AudioLines,
  "3d": Box,
  finance: Wallet,
  automation: Workflow,
  maps: MapPinned,
};
