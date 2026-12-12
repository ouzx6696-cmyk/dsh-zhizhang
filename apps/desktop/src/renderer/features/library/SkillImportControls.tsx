import React, { useEffect, useRef, useState } from "react";
import { FolderPlus, Plus, Trash2, Upload } from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Button } from "@zhizhang/ui/primitives";
import type { Mode } from "../../../shared/views";
import { saveSettings } from "../../state/controller";
import { desktop } from "../../state/desktop";
import { useDesktop } from "../../state/store";
import { notifyError } from "../../format";

function normalizeSkillId(raw: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/\.md$/i, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return clean.slice(0, 56) || `imported-${Date.now().toString(36)}`;
}

export function SkillImportControls({
  mode,
  readonly,
  onImported,
}: {
  mode: Mode;
  readonly: boolean;
  onImported: (skillId: string) => Promise<void>;
}) {
  const settings = useDesktop((s) => s.settings);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dirInputRef = useRef<HTMLInputElement>(null);
  const [dirInput, setDirInput] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    dirInputRef.current?.setAttribute("webkitdirectory", "");
  }, []);

  const extraDirs = settings?.skills?.extraDirs ?? [];
  const disabled = settings?.skills?.disabled ?? [];

  const handleSingleFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      const content = await file.text();
      const skillId = normalizeSkillId(file.name);
      await desktop.workbench("skills.save", { mode, skillId, operation: "install", content });
      notify({ tone: "success", text: C.warehouse.importSkillDone(skillId, 0) });
      await onImported(skillId);
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleDirectory = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setBusy(true);
    try {
      const mdFiles = Array.from(files).filter((f) => f.name.toLowerCase().endsWith(".md"));
      if (mdFiles.length === 0) {
        notify({ tone: "warning", text: C.warehouse.importSkillMissing });
        return;
      }
      if (mdFiles.filter((f) => f.name.toUpperCase() === "SKILL.MD").length > 1)
        throw new Error("一次请选择一个技能包");
      const entryFile =
        mdFiles.find((f) => f.name.toUpperCase() === "SKILL.MD") ??
        mdFiles.find((f) => f.name.toLowerCase() === "readme.md") ??
        mdFiles[0];
      const parts = (entryFile.webkitRelativePath || entryFile.name).split("/");
      const folderName = parts.length >= 2 ? parts[parts.length - 2] : entryFile.name;
      const skillId = normalizeSkillId(folderName);
      const entryRel = entryFile.webkitRelativePath || entryFile.name;
      const rootPrefix = entryRel.includes("/")
        ? entryRel.slice(0, entryRel.lastIndexOf("/") + 1)
        : "";

      const content = await entryFile.text();
      const references: Array<{ path: string; content: string }> = [];
      for (const f of mdFiles) {
        if (f === entryFile) continue;
        const fullRel = f.webkitRelativePath || f.name;
        if (rootPrefix && !fullRel.startsWith(rootPrefix)) continue;
        const rel =
          rootPrefix && fullRel.startsWith(rootPrefix) ? fullRel.slice(rootPrefix.length) : f.name;
        const cleanRel = rel.replace(/\\/g, "/").replace(/^\/+/, "");
        if (!cleanRel || cleanRel.includes("..")) continue;
        references.push({ path: cleanRel, content: await f.text() });
      }
      await desktop.workbench("skills.save", {
        mode,
        skillId,
        operation: "install",
        content,
        references,
      });
      notify({ tone: "success", text: C.warehouse.importSkillDone(skillId, references.length) });
      await onImported(skillId);
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(false);
    }
  };

  const addExtraDir = async () => {
    const clean = dirInput.trim();
    if (!clean || extraDirs.includes(clean)) return;
    setBusy(true);
    try {
      await saveSettings({ skills: { disabled, extraDirs: [...extraDirs, clean] } });
      setDirInput("");
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(false);
    }
  };

  const removeExtraDir = async (dir: string) => {
    setBusy(true);
    try {
      await saveSettings({
        skills: { disabled, extraDirs: extraDirs.filter((d) => d !== dir) },
      });
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="zz-panel-box">
      <h3>{C.warehouse.importSkillTitle}</h3>
      <div className="zz-row">
        <Button
          size="xs"
          variant="soft"
          disabled={readonly || busy}
          data-testid="skill-import-file"
          onClick={() => fileInputRef.current?.click()}
        >
          <Upload size={12} aria-hidden="true" />
          {C.warehouse.importSkillFile}
        </Button>
        <Button
          size="xs"
          variant="soft"
          disabled={readonly || busy}
          data-testid="skill-import-dir"
          onClick={() => dirInputRef.current?.click()}
        >
          <FolderPlus size={12} aria-hidden="true" />
          {C.warehouse.importSkillDir}
        </Button>
      </div>
      <input
        ref={fileInputRef}
        type="file"
        accept=".md,text/markdown"
        hidden
        onChange={(e) => {
          void handleSingleFile(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <input
        ref={dirInputRef}
        type="file"
        hidden
        onChange={(e) => {
          void handleDirectory(e.target.files);
          e.target.value = "";
        }}
      />
      <details className="zz-report-box">
        <summary>{C.warehouse.extraDirsTitle}</summary>
        <div className="zz-stack">
          <div className="zz-row">
            <input
              type="text"
              className="zz-input"
              value={dirInput}
              disabled={busy}
              placeholder={C.warehouse.extraDirPlaceholder}
              onChange={(e) => setDirInput(e.target.value)}
            />
            <Button
              size="xs"
              variant="soft"
              disabled={busy || !dirInput.trim()}
              onClick={() => void addExtraDir()}
            >
              <Plus size={12} aria-hidden="true" />
              {C.warehouse.extraDirAdd}
            </Button>
          </div>
          {extraDirs.length > 0 ? (
            <ul className="zz-source-list">
              {extraDirs.map((dir) => (
                <li key={dir} className="zz-row">
                  <span className="zz-muted">{dir}</span>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void removeExtraDir(dir)}
                  >
                    <Trash2 size={12} aria-hidden="true" />
                    {C.warehouse.extraDirRemove}
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </details>
    </section>
  );
}
