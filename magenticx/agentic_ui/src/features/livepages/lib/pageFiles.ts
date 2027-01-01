/**
 * A live page's files, as the panel lists them and as the card counts them:
 * the page's own folder as a tree, the user's uploads it shows, what each file
 * is, and "18 photos · 1 Excel". Pure; words come from the `livepages`
 * catalogue.
 */
import { i18n } from "@/shared/lib/i18n";
import type { LivePageFile, LivePageFileKind, LivePageVersion } from "@/shared/lib/types";

export type PageTreeFile = { type: "file"; path: string; name: string; size: number; kind: LivePageFileKind };
export type PageTreeFolder = { type: "folder"; path: string; name: string; size: number; children: PageTreeNode[] };
export type PageTreeNode = PageTreeFile | PageTreeFolder;

const ENTRY = "index.html";

/** The order files are read in: the page, how it looks, what it does, then the rest; folders last. */
const KIND_ORDER: LivePageFileKind[] = ["page", "style", "script", "sheet", "document", "image", "video", "audio", "other"];

function rank(node: PageTreeNode): number {
  if (node.type === "folder") return KIND_ORDER.length + 1;
  return node.name === ENTRY ? -1 : KIND_ORDER.indexOf(node.kind);
}

const byReading = (a: PageTreeNode, b: PageTreeNode): number =>
  rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { numeric: true });

/** `files` as a folder named `name`: the part of each path before `prefix` is dropped. */
function treeOf(name: string, prefix: string, files: readonly LivePageFile[]): PageTreeFolder {
  const root: PageTreeFolder = { type: "folder", path: prefix, name, size: 0, children: [] };
  for (const file of files) {
    const parts = (file.path.startsWith(prefix) ? file.path.slice(prefix.length) : file.path).split("/").filter(Boolean);
    const fileName = parts.pop();
    if (!fileName) continue;
    let folder = root;
    folder.size += file.size;
    for (const part of parts) {
      let next = folder.children.find((node): node is PageTreeFolder => node.type === "folder" && node.name === part);
      if (!next) {
        next = { type: "folder", path: `${folder.path}${part}/`, name: part, size: 0, children: [] };
        folder.children.push(next);
      }
      next.size += file.size;
      folder = next;
    }
    folder.children.push({ type: "file", path: file.path, name: fileName, size: file.size, kind: file.kind });
  }
  const sort = (folder: PageTreeFolder) => {
    folder.children.sort(byReading);
    for (const node of folder.children) if (node.type === "folder") sort(node);
  };
  sort(root);
  return root;
}

/** The page's own folder. */
export const pageTree = (page: LivePageVersion): PageTreeFolder => treeOf(page.folder, `output/${page.folder}/`, page.files);

/** The user's uploads the page shows, or null when it shows none. */
export const uploadsTree = (page: LivePageVersion): PageTreeFolder | null =>
  page.inputs.length ? treeOf(i18n.t("livepages:files.uploads"), "input/", page.inputs) : null;

const DATA_FILE = /^data\.(js|json)$/i;

const FILE_KEYS = {
  page: "livepages:files.kind.page",
  style: "livepages:files.kind.style",
  script: "livepages:files.kind.script",
  image: "livepages:files.kind.image",
  video: "livepages:files.kind.video",
  audio: "livepages:files.kind.audio",
  sheet: "livepages:files.kind.sheet",
  document: "livepages:files.kind.document",
  other: "livepages:files.kind.other",
} as const satisfies Record<LivePageFileKind, string>;

/** What a file is, in a few plain words: "how it looks". */
export const fileRole = (file: Pick<PageTreeFile, "name" | "kind">): string =>
  i18n.t(DATA_FILE.test(file.name) ? "livepages:files.kind.data" : FILE_KEYS[file.kind]);

const EXCEL = /\.xls[a-z]?$/i;

/** What the page shows of the user's: ["18 photos", "1 Excel"], only what there is. */
export function uploadCounts(inputs: readonly LivePageFile[]): string[] {
  const count = (match: (file: LivePageFile) => boolean) => inputs.filter(match).length;
  const excel = (file: LivePageFile) => file.kind === "sheet" && EXCEL.test(file.path);
  const known = new Set<LivePageFileKind>(["image", "sheet", "video", "audio"]);
  const counts = [
    ["livepages:count.photos", count((file) => file.kind === "image")],
    ["livepages:count.excel", count(excel)],
    ["livepages:count.sheets", count((file) => file.kind === "sheet" && !excel(file))],
    ["livepages:count.videos", count((file) => file.kind === "video")],
    ["livepages:count.audio", count((file) => file.kind === "audio")],
    ["livepages:count.documents", count((file) => !known.has(file.kind))],
  ] as const;
  return counts.flatMap(([key, n]) => (n ? [i18n.t(key, { count: n })] : []));
}

/** "3 files": what the agent wrote. */
export const pageFileCount = (page: Pick<LivePageVersion, "files">): string =>
  i18n.t("livepages:count.files", { count: page.files.length });

/** The card's one line: "Live page · 18 photos · 1 Excel", or the page's own files when it shows none of the user's. */
export const pageSummary = (page: Pick<LivePageVersion, "inputs" | "files">): string => {
  const uploads = uploadCounts(page.inputs);
  return [i18n.t("livepages:card.kind"), ...(uploads.length ? uploads : [pageFileCount(page)])].join(" · ");
};
