import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion } from "framer-motion";
import {
  File as FileIcon,
  FileCode,
  FileText,
  Folder,
  FolderOpen,
  Image as ImageIcon,
} from "lucide-react";

import { buildSkillFileTree, cn } from "@/shared/lib/utils";
import type { SkillFile, SkillTreeNode } from "@/shared/lib/types";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { useFillAvailableHeight } from "@/features/plugins/hooks/useFillAvailableHeight";
import { SKILL_ENTRY_FILE, skillFileView } from "@/features/plugins/lib/skillFiles";
import { SkillFileContent } from "./SkillFileContent";

/**
 * A skill's folder as one two-pane viewer (the skill page's "What's inside"
 * and a built-in skill's fold): the file tree on the left, the selected
 * file's one content panel on the right (SkillFileContent), SKILL.md chosen
 * first. On a phone the tree gives way to a file picker above the panel.
 * The tree shows even for a skill that is only SKILL.md; a button in the
 * panel's header hides it to give the file the full width, and brings it back.
 * With `fill` (the skill page) both panes run to the bottom of the screen;
 * otherwise (a built-in skill's fold) they keep a fixed 26rem.
 */

/**
 * Room left under the panes: the Plugins body's bottom padding (`pb-16`), so
 * the page ends exactly at the screen's bottom and does not scroll.
 */
const FILL_GAP = 64;

type SkillFilesViewerProps = {
  files: SkillFile[];
  fallbackContent: string;
  prefersReducedMotion: boolean | null;
  /** Run the panes to the bottom of the screen instead of a fixed height. */
  fill?: boolean;
};

/** The tree's glyph for a file, by the way the viewer shows it. */
const iconForFile = (file: SkillFile | undefined) => {
  if (!file) return FileIcon;
  const kind = skillFileView(file).kind;
  if (kind === "markdown" || kind === "text" || kind === "csv") return FileText;
  if (kind === "image") return ImageIcon;
  if (kind === "code") return FileCode;
  return FileIcon;
};

export default function SkillFilesViewer({
  files: givenFiles,
  fallbackContent,
  prefersReducedMotion,
  fill = false,
}: SkillFilesViewerProps) {
  const { t } = useTranslation("plugins");
  const [treeOpen, setTreeOpen] = useState(true);
  const filled = useFillAvailableHeight<HTMLDivElement>(FILL_GAP);
  // The tree always shows, even for a skill that is only SKILL.md: with no
  // file list, the parsed body stands in as that one file.
  const files = useMemo<SkillFile[]>(
    () =>
      givenFiles.length > 0
        ? givenFiles
        : [
            {
              path: SKILL_ENTRY_FILE,
              content: fallbackContent || "",
              encoding: "utf-8",
              size: new Blob([fallbackContent || ""]).size,
            },
          ],
    [givenFiles, fallbackContent],
  );
  const sortedPaths = useMemo(() => files.map((f) => f.path), [files]);
  const tree = useMemo(() => buildSkillFileTree(sortedPaths), [sortedPaths]);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [activePath, setActivePath] = useState<string>(
    files.some((f) => f.path === SKILL_ENTRY_FILE) ? SKILL_ENTRY_FILE : (files[0]?.path ?? SKILL_ENTRY_FILE),
  );

  const flatRows = useMemo(() => {
    const rows: { node: SkillTreeNode; depth: number }[] = [];
    const walk = (nodes: SkillTreeNode[], depth: number) => {
      for (const node of nodes) {
        rows.push({ node, depth });
        if (node.isDir && !collapsed[node.path]) walk(node.children, depth + 1);
      }
    };
    walk(tree, 0);
    return rows;
  }, [tree, collapsed]);

  const byPath = useMemo(() => new Map(files.map((f) => [f.path, f])), [files]);
  const activeFile = byPath.get(activePath) ?? files[0];
  const motionProps = prefersReducedMotion
    ? { initial: false as const }
    : {
        initial: { opacity: 0 },
        animate: { opacity: 1 },
        exit: { opacity: 0 },
        transition: { duration: 0.14, ease: "easeOut" as const },
      };

  return (
    <div
      ref={fill ? filled.ref : undefined}
      style={fill && filled.height ? { height: filled.height } : undefined}
      className={cn(
        "flex flex-col gap-3 md:grid md:grid-rows-1",
        treeOpen ? "md:grid-cols-[minmax(0,13rem),1fr]" : "md:grid-cols-1",
        !fill && "md:h-[26rem]",
      )}
    >
      <div className="shrink-0 md:hidden">
        <Select value={activeFile?.path} onValueChange={setActivePath}>
          <SelectTrigger aria-label={t("files.file")} className="h-10 rounded-xl font-mono text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {files.map((file) => (
              <SelectItem key={file.path} value={file.path} className="font-mono text-xs">
                {file.path}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <nav
        aria-label={t("files.files")}
        className={cn(
          "scrollbar-muted hidden min-h-0 overflow-y-auto rounded-[1.1rem] bg-muted/40 p-2",
          treeOpen && "md:block",
        )}
      >
        {flatRows.map(({ node, depth }) => {
          const indent = { paddingLeft: `${depth * 14 + 8}px` };
          if (node.isDir) {
            const isCollapsed = Boolean(collapsed[node.path]);
            const FolderGlyph = isCollapsed ? Folder : FolderOpen;
            return (
              <button
                key={node.path}
                type="button"
                onClick={() => setCollapsed((prev) => ({ ...prev, [node.path]: !prev[node.path] }))}
                style={indent}
                aria-expanded={!isCollapsed}
                className="flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-ring [@media(pointer:coarse)]:min-h-11"
              >
                <FolderGlyph className="h-3.5 w-3.5 shrink-0" aria-hidden />
                <span className="truncate">{node.name}</span>
              </button>
            );
          }
          const FileGlyph = iconForFile(byPath.get(node.path));
          const isActive = activePath === node.path;
          return (
            <button
              key={node.path}
              type="button"
              onClick={() => setActivePath(node.path)}
              aria-current={isActive ? "true" : undefined}
              style={indent}
              className={cn(
                "flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-xs transition-colors focus-ring [@media(pointer:coarse)]:min-h-11",
                isActive
                  ? "bg-primary/10 text-primary"
                  : "text-foreground hover:bg-[hsl(var(--hover-surface))]",
              )}
            >
              <FileGlyph className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span className="truncate">{node.name}</span>
            </button>
          );
        })}
      </nav>

      <div className={cn("min-h-0 min-w-0 flex-1", !fill && "max-md:h-[26rem]")}>
        <AnimatePresence mode="wait" initial={false}>
          {activeFile ? (
            <motion.div key={activeFile.path} {...motionProps} className="h-full">
              <SkillFileContent
                file={activeFile}
                treeOpen={treeOpen}
                onToggleTree={() => setTreeOpen((open) => !open)}
              />
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </div>
  );
}
