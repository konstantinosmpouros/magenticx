import { useMemo, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { Trans, useTranslation } from "react-i18next";
import { FileText, Lock, Plus, Sparkles, Trash2, Upload } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { ToggleSwitch } from "@/shared/ui/surfaces";
import type { AgentDraftFile } from "@/shared/lib/types";
import {
  FILE_EXTENSIONS,
  MAX_DESCRIPTION_CHARS,
  MAX_FILE_BYTES,
  MAX_FILES,
  MAX_TOTAL_BYTES,
  byteLength,
  draftUsage,
  isAllowedFile,
  normaliseFilePath,
} from "@/features/agents/lib/agentRules";
import { MANIFEST_FILE, PROMPT_FILE, slugify } from "@/features/agents/lib/agentSpec";
import { ROOT_UID, fieldId } from "@/features/agents/lib/agentIssues";
import { type AgentsT } from "@/features/agents/lib/i18n";
import { formatBytes } from "@/shared/lib/i18n/format";
import { useBuilder } from "../builderContext";
import { CatalogPicker } from "./CatalogPicker";
import { IconPicker } from "./IconPicker";
import { InstructionsEditor, ModelSelect } from "./controls";
import { EmptyNote, Field, FieldIssues, SectionHeading } from "./fields";
import { ICON_BUTTON, INPUT, SMALL_BUTTON } from "@/shared/lib/consts/panel";
import { invalidProps } from "./fieldProps";

/**
 * The main agent's tabs, but Tools (ToolsSection) and Approvals
 * (ApprovalsSection): Identity, Instructions, Skills and Files. Each edits the shared draft through
 * the builder's dispatch and shows the issues placed on its fields.
 */

export function IdentitySection() {
  const { t } = useTranslation("agents");
  const { draft, dispatch, mode, catalogs, issuesFor, touch } = useBuilder();
  const nameIssues = issuesFor(ROOT_UID, "name");
  const descriptionIssues = issuesFor(ROOT_UID, "description");
  const modelIssues = issuesFor(ROOT_UID, "model");
  const iconIssues = issuesFor(ROOT_UID, "icon");
  const generalIssues = issuesFor(ROOT_UID, "general");
  const nameId = fieldId(ROOT_UID, "name");
  return (
    <div className="flex flex-col gap-5">
      {generalIssues.length ? <FieldIssues issues={generalIssues} /> : null}
      <Field
        label={t("fields.name")}
        htmlFor={nameId}
        required
        issues={nameIssues}
        issuesId={`${nameId}-issues`}
        hint={
          draft.slug ? (
            <>
              {t("inspector.identity.identifier")}{" "}
              <code className="rounded bg-muted/60 px-1 py-px font-mono text-[11px]">{draft.slug}</code>
              {mode === "edit" ? t("inspector.identity.slugFixed") : t("inspector.identity.slugFromName")}
            </>
          ) : null
        }
      >
        <input
          id={nameId}
          className={INPUT}
          value={draft.name}
          maxLength={120}
          placeholder={t("inspector.identity.namePlaceholder")}
          autoComplete="off"
          onChange={(event) =>
            dispatch({
              type: "set-name",
              value: event.target.value,
              // On create the slug follows the name — unless an import gave it
              // its own; on edit it never changes.
              followSlug: mode === "create" && (!draft.slug || draft.slug === slugify(draft.name)),
            })
          }
          onBlur={() => touch(ROOT_UID, "name")}
          {...invalidProps(nameIssues, `${nameId}-issues`)}
        />
      </Field>

      <Field
        label={t("fields.description")}
        htmlFor={fieldId(ROOT_UID, "description")}
        issues={descriptionIssues}
        issuesId={`${fieldId(ROOT_UID, "description")}-issues`}
        aside={
          <span className="text-[11px] tabular-nums text-muted-foreground">
            {draft.description.length}/{MAX_DESCRIPTION_CHARS}
          </span>
        }
        hint={t("inspector.identity.descriptionHint")}
      >
        <textarea
          id={fieldId(ROOT_UID, "description")}
          className={cn(INPUT, "min-h-[3rem] resize-y")}
          value={draft.description}
          rows={2}
          placeholder={t("inspector.identity.descriptionPlaceholder")}
          onChange={(event) => dispatch({ type: "set", field: "description", value: event.target.value })}
          {...invalidProps(descriptionIssues, `${fieldId(ROOT_UID, "description")}-issues`)}
        />
      </Field>

      <Field
        label={t("fields.model")}
        tour="agent-model"
        htmlFor={fieldId(ROOT_UID, "model")}
        issues={modelIssues}
        issuesId={`${fieldId(ROOT_UID, "model")}-issues`}
        hint={
          catalogs.modelsFailed ? (
            <span role="alert">
              {t("inspector.identity.modelsFailed")}{" "}
              <button
                type="button"
                onClick={catalogs.retryModels}
                className="font-medium text-primary hover:underline focus-ring"
              >
                {t("inspector.tryAgain")}
              </button>
            </span>
          ) : (
            t("inspector.identity.modelHint")
          )
        }
      >
        <ModelSelect
          id={fieldId(ROOT_UID, "model")}
          value={draft.model}
          groups={catalogs.modelGroups}
          providers={catalogs.providers}
          loading={!catalogs.modelsLoaded}
          onChange={(value) => dispatch({ type: "set", field: "model", value })}
          invalid={modelIssues.some((i) => i.severity === "error")}
          describedBy={modelIssues.length ? `${fieldId(ROOT_UID, "model")}-issues` : undefined}
        />
      </Field>

      <Field
        label={t("fields.icon")}
        htmlFor={fieldId(ROOT_UID, "icon")}
        issues={iconIssues}
        issuesId={`${fieldId(ROOT_UID, "icon")}-issues`}
        hint={t("inspector.identity.iconHint")}
      >
        <IconPicker
          id={fieldId(ROOT_UID, "icon")}
          value={draft.icon}
          onChange={(value) => dispatch({ type: "set", field: "icon", value })}
          invalid={iconIssues.some((i) => i.severity === "error")}
          describedBy={iconIssues.length ? `${fieldId(ROOT_UID, "icon")}-issues` : undefined}
        />
      </Field>
    </div>
  );
}

export function InstructionsSection() {
  const { t } = useTranslation("agents");
  const { draft, dispatch, issuesFor, touch } = useBuilder();
  const issues = issuesFor(ROOT_UID, "prompt");
  const memoryIssues = issuesFor(ROOT_UID, "memory");
  const id = fieldId(ROOT_UID, "prompt");
  return (
    <div className="flex flex-col gap-5">
      <Field
        label={t("fields.prompt")}
        tour="agent-instructions"
        htmlFor={id}
        required
        issues={issues}
        issuesId={`${id}-issues`}
        hint={t("inspector.instructions.hint")}
      >
        <InstructionsEditor
          id={id}
          value={draft.prompt}
          fileName={PROMPT_FILE}
          minRows={16}
          placeholder={t("inspector.instructions.placeholder")}
          onChange={(value) => dispatch({ type: "set", field: "prompt", value })}
          onBlur={() => touch(ROOT_UID, "prompt")}
          invalid={issues.some((i) => i.severity === "error")}
          describedBy={issues.length ? `${id}-issues` : undefined}
        />
      </Field>

      <div className="flex items-start justify-between gap-4 rounded-2xl border border-border/60 bg-muted/20 px-4 py-3">
        <div className="min-w-0">
          <p className="text-[13px] font-semibold text-foreground">{t("inspector.instructions.memory")}</p>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            {t("inspector.instructions.memoryHint")}
          </p>
          <FieldIssues issues={memoryIssues} />
        </div>
        <span id={fieldId(ROOT_UID, "memory")} tabIndex={-1}>
          <ToggleSwitch
            checked={draft.memory}
            onToggle={() => dispatch({ type: "set", field: "memory", value: !draft.memory })}
            label={draft.memory ? t("inspector.instructions.memoryOff") : t("inspector.instructions.memoryOn")}
          />
        </span>
      </div>
    </div>
  );
}

export function SkillsSection() {
  const { t } = useTranslation("agents");
  const { draft, dispatch, mySkills, issuesFor } = useBuilder();
  const issues = issuesFor(ROOT_UID, "skills");
  const selected = useMemo(() => new Set(draft.skills), [draft.skills]);
  const groups = useMemo(
    () => [
      {
        heading: t("skills.yours"),
        items: mySkills.map((skill) => ({
          key: skill.name,
          title: skill.name,
          subtitle: skill.description,
          keywords: skill.category,
          badge:
            skill.type === "custom" ? (
              <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                {t("inspector.skills.custom")}
              </span>
            ) : undefined,
        })),
      },
    ],
    [mySkills, t],
  );
  return (
    <div className="flex flex-col gap-3">
      <SectionHeading
        title={t("fields.skills")}
        description={t("inspector.skills.description")}
        aside={
          <CatalogPicker
            label={t("inspector.skills.add")}
            title={t("inspector.skills.add")}
            placeholder={t("inspector.skills.search")}
            empty={t("inspector.skills.noMatch")}
            groups={groups}
            selected={selected}
            disabled={!mySkills.length}
            icon={<Sparkles className="h-3.5 w-3.5" aria-hidden />}
            onToggle={(name) =>
              dispatch({ type: selected.has(name) ? "remove-skill" : "add-skill", name })
            }
          />
        }
      />
      <div id={fieldId(ROOT_UID, "skills")} tabIndex={-1} className="focus-visible:outline-none">
        <FieldIssues issues={issues} />
      </div>
      {!mySkills.length && !draft.skills.length ? (
        <EmptyNote>
          {t("inspector.skills.poolEmpty")}
        </EmptyNote>
      ) : !draft.skills.length ? (
        <EmptyNote>{t("inspector.skills.none")}</EmptyNote>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {draft.skills.map((name) => {
            const skill = mySkills.find((s) => s.name === name);
            return (
              <li
                key={name}
                className="flex items-center gap-2.5 rounded-xl border border-border/60 bg-background/60 px-3 py-2"
              >
                <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <Sparkles className="h-3.5 w-3.5" aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-foreground">{name}</span>
                  {skill?.description ? (
                    <span className="block truncate text-xs text-muted-foreground">
                      {skill.description}
                    </span>
                  ) : null}
                </span>
                <button
                  type="button"
                  className={cn(ICON_BUTTON, "hover:text-destructive")}
                  aria-label={t("inspector.skills.remove", { name })}
                  onClick={() => dispatch({ type: "remove-skill", name })}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Where the agent's folder is mounted at run time — the path its instructions use. */
const REFERENCE_MOUNT = "/reference/";

/** Read one dropped or picked file as text. Agent folders are text-only. */
const readTextFile = (file: File, t: AgentsT): Promise<AgentDraftFile | { error: string }> =>
  new Promise((resolve) => {
    if (!isAllowedFile(file.name)) {
      resolve({ error: t("inspector.files.onlyTypes", { path: file.name, types: FILE_EXTENSIONS.join(", ") }) });
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      resolve({ error: t("inspector.files.overSize", { path: file.name, max: formatBytes(MAX_FILE_BYTES) }) });
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => resolve({ error: t("inspector.files.unreadable", { path: file.name }) });
    reader.onload = () => resolve({ path: file.name, content: String(reader.result ?? "") });
    reader.readAsText(file);
  });

export function FilesSection() {
  const { t } = useTranslation("agents");
  const { draft, dispatch, issuesFor, openFile, setOpenFile } = useBuilder();
  const issues = issuesFor(ROOT_UID, "files");
  const usage = useMemo(() => draftUsage(draft), [draft]);
  const [newPath, setNewPath] = useState("");
  const [error, setError] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Every path a save writes already: the prompts and the reference files.
  const taken = useMemo(() => {
    const paths = new Set<string>([PROMPT_FILE, MANIFEST_FILE, ...draft.files.map((f) => f.path)]);
    return paths;
  }, [draft.files]);

  const addFiles = (incoming: AgentDraftFile[], errors: string[]) => {
    const accepted: AgentDraftFile[] = [];
    for (const file of incoming) {
      const path = normaliseFilePath(file.path);
      if (!path) {
        errors.push(t("inspector.files.badPath", { path: file.path }));
      } else if (!isAllowedFile(path)) {
        errors.push(t("inspector.files.onlyTypes", { path, types: FILE_EXTENSIONS.join(", ") }));
      } else if (taken.has(path) || path.startsWith("subagents/")) {
        errors.push(t("inspector.files.taken", { path }));
      } else if (usage.fileCount + accepted.length >= MAX_FILES) {
        errors.push(t("inspector.files.tooMany", { max: MAX_FILES }));
        break;
      } else {
        accepted.push({ path, content: file.content });
      }
    }
    if (accepted.length) {
      dispatch({ type: "add-files", files: accepted });
      setOpenFile(accepted[0].path);
    }
    setError(errors.join(" "));
  };

  const ingest = async (list: FileList | null) => {
    if (!list?.length) return;
    const results = await Promise.all(Array.from(list).map((file) => readTextFile(file, t)));
    const errors: string[] = [];
    const ok: AgentDraftFile[] = [];
    for (const result of results) {
      if ("error" in result) errors.push(result.error);
      else ok.push(result);
    }
    addFiles(ok, errors);
  };

  const fileShare = Math.min(1, usage.fileCount / MAX_FILES);
  const byteShare = Math.min(1, usage.totalBytes / MAX_TOTAL_BYTES);

  return (
    <div
      className={cn(
        "flex flex-col gap-4 rounded-2xl transition-shadow",
        dragOver && "ring-2 ring-primary/60 ring-offset-4 ring-offset-background",
      )}
      onDragOver={(event: DragEvent) => {
        event.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(event: DragEvent) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOver(false);
      }}
      onDrop={(event: DragEvent) => {
        event.preventDefault();
        setDragOver(false);
        void ingest(event.dataTransfer.files);
      }}
    >
      <SectionHeading
        title={t("inspector.files.title")}
        description={
          <Trans
            t={t}
            i18nKey="inspector.files.description"
            values={{ path: `${REFERENCE_MOUNT}notes/style.md` }}
            components={{ code: <code className="font-mono" /> }}
          />
        }
        aside={
          <>
            <button type="button" className={SMALL_BUTTON} onClick={() => inputRef.current?.click()}>
              <Upload className="h-3.5 w-3.5" aria-hidden /> {t("inspector.files.upload")}
            </button>
            <input
              ref={inputRef}
              type="file"
              multiple
              accept={FILE_EXTENSIONS.join(",")}
              className="hidden"
              tabIndex={-1}
              aria-hidden
              onChange={(event: ChangeEvent<HTMLInputElement>) => {
                void ingest(event.target.files);
                event.target.value = "";
              }}
            />
          </>
        }
      />

      {/* Usage, counted as the server counts it: the user's own files by count (the
          prompts are not counted), everything by size. */}
      <div id={fieldId(ROOT_UID, "files")} tabIndex={-1} className="rounded-xl border border-border/60 bg-muted/20 px-3.5 py-3 focus-ring">
        <div className="flex items-baseline justify-between gap-3 text-xs">
          <span className="font-medium text-foreground tabular-nums">
            {t("inspector.files.count", { count: usage.fileCount, max: MAX_FILES })}
          </span>
          <span className="tabular-nums text-muted-foreground">
            {t("inspector.files.size", { size: formatBytes(usage.totalBytes), max: formatBytes(MAX_TOTAL_BYTES) })}
          </span>
        </div>
        {/* The fill is a full-width pill slid left by what is not used yet, its
            left end hidden by the track's clip: the same shape as a pill that
            grows, but it moves with `transform`, not `width` (plan 45). */}
        <div className="mt-2 grid grid-cols-2 gap-2" aria-hidden>
          {[fileShare, byteShare].map((share, index) => (
            <span key={index} className="h-1.5 overflow-hidden rounded-full bg-muted">
              <span
                className={cn(
                  "block h-full w-full rounded-full transition-transform duration-300",
                  share >= 1 ? "bg-destructive" : share > 0.85 ? "bg-[hsl(var(--warning))]" : "bg-primary/70",
                )}
                style={{ transform: `translateX(${Math.min(Math.max(share * 100, 2), 100) - 100}%)` }}
              />
            </span>
          ))}
        </div>
        <p className="mt-2 text-[11px] text-muted-foreground">
          {t("inspector.files.usageHint", { max: MAX_FILES })}
        </p>
        <FieldIssues issues={issues} />
      </div>

      {draft.files.length ? (
        <ul className="flex flex-col gap-1.5">
          {draft.files.map((file) => {
            const open = openFile === file.path;
            const fileIssues = issuesFor(ROOT_UID, "files").filter((i) => i.target.file === file.path);
            return (
              <li key={file.path} className="flex flex-col gap-1.5">
                <div
                  className={cn(
                    "group flex items-center gap-2 rounded-xl border px-3 py-2 transition-colors",
                    open ? "border-primary/40 bg-primary/[0.06]" : "border-border/60 bg-background/60",
                    fileIssues.length && "border-destructive/50",
                  )}
                >
                  <button
                    type="button"
                    onClick={() => setOpenFile(open ? null : file.path)}
                    aria-expanded={open}
                    className="flex min-w-0 flex-1 items-center gap-2 rounded-md text-left focus-ring"
                  >
                    <FileText className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" aria-hidden />
                    <span className="truncate font-mono text-xs text-foreground">
                      <span className="text-muted-foreground">{REFERENCE_MOUNT}</span>
                      {file.path}
                    </span>
                    <span className="ml-auto flex-shrink-0 text-[11px] tabular-nums text-muted-foreground">
                      {formatBytes(byteLength(file.content))}
                    </span>
                  </button>
                  <button
                    type="button"
                    className={cn(ICON_BUTTON, "h-6 w-6 hover:text-destructive")}
                    aria-label={t("inspector.files.remove", { path: file.path })}
                    onClick={() => {
                      dispatch({ type: "remove-file", path: file.path });
                      if (open) setOpenFile(null);
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden />
                  </button>
                </div>
                {open ? (
                  <textarea
                    className={cn(INPUT, "min-h-[9rem] resize-y font-mono text-xs")}
                    value={file.content}
                    onChange={(event) =>
                      dispatch({ type: "update-file", path: file.path, content: event.target.value })
                    }
                    placeholder={t("inspector.files.contentsPlaceholder")}
                    aria-label={t("inspector.files.contents", { path: file.path })}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyNote>{t("inspector.files.none")}</EmptyNote>
      )}

      <div className="flex items-center gap-2">
        <input
          className={cn(INPUT, "font-mono text-xs")}
          value={newPath}
          onChange={(event) => setNewPath(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && newPath.trim()) {
              event.preventDefault();
              addFiles([{ path: newPath, content: "" }], []);
              setNewPath("");
            }
          }}
          // eslint-disable-next-line no-restricted-syntax -- a sample path, not copy
          placeholder="notes/style-guide.md"
          aria-label={t("inspector.files.newPath")}
        />
        <button
          type="button"
          className={cn(SMALL_BUTTON, "py-2")}
          disabled={!newPath.trim()}
          onClick={() => {
            addFiles([{ path: newPath, content: "" }], []);
            setNewPath("");
          }}
        >
          <Plus className="h-3.5 w-3.5" aria-hidden /> {t("inspector.files.add")}
        </button>
      </div>
      {error ? (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <Lock className="h-3 w-3" aria-hidden />
        {t("inspector.files.textOnly", { types: FILE_EXTENSIONS.join(", "), max: formatBytes(MAX_FILE_BYTES) })}
      </p>
    </div>
  );
}
