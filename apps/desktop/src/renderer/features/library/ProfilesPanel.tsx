import React, { useCallback, useEffect, useState } from "react";
import { Check, Trash2 } from "lucide-react";
import { DESKTOP_COPY, WORKBENCH_COPY } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Button, Skeleton } from "@zhizhang/ui/primitives";
import type { ProfileFileView, ProfileSummaryView } from "@zhizhang/workbench/contract";
import { askConfirm } from "../../state/confirm";
import { desktop } from "../../state/desktop";
import { useDesktop } from "../../state/store";
import { notifyError } from "../../format";
import { ProfileForkSection, ProfileMethodEditor, type MethodViewMode } from "./ProfileForkSection";

const C = DESKTOP_COPY;

export function ProfilesPanel() {
  const readonly = useDesktop((s) => Boolean(s.workspace?.readonly));
  const revision = useDesktop((s) => s.revisions.profiles);

  const [mode, setMode] = useState<"fanqie" | "toutiao">("fanqie");
  const [profiles, setProfiles] = useState<ProfileSummaryView[] | null>(null);
  const [activeProfile, setActiveProfile] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [files, setFiles] = useState<ProfileFileView[]>([]);
  const [selectedFile, setSelectedFile] = useState("");
  const [text, setText] = useState("");
  const [savedText, setSavedText] = useState("");
  const [baseText, setBaseText] = useState<string | undefined>(undefined);
  const [forkName, setForkName] = useState("");
  const [forkOverlay, setForkOverlay] = useState(true);
  const [viewMode, setViewMode] = useState<MethodViewMode>("split");
  const [busy, setBusy] = useState("");

  const loadList = useCallback(async () => {
    try {
      const res = await desktop.workbench("profiles.list", { mode });
      setProfiles(res.profiles);
      setActiveProfile(res.active);
      setSelectedId((prev) =>
        res.profiles.some((p) => p.id === prev) ? prev : res.active || res.profiles[0]?.id || "",
      );
    } catch (err) {
      notifyError(err);
    }
  }, [mode]);

  useEffect(() => {
    setProfiles(null);
    setSelectedId("");
    setFiles([]);
    setSelectedFile("");
    void loadList();
  }, [loadList, revision]);

  const loadDetail = useCallback(async () => {
    if (!selectedId) return;
    try {
      const detail = await desktop.workbench("profiles.detail", { mode, profile: selectedId });
      setFiles(detail.files);
      setSelectedFile((prev) =>
        detail.files.some((f) => f.id === prev) ? prev : (detail.files[0]?.id ?? ""),
      );
    } catch (err) {
      notifyError(err);
    }
  }, [mode, selectedId]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail, revision]);

  const loadMethod = useCallback(async () => {
    if (!selectedId || !selectedFile) return;
    try {
      const res = await desktop.workbench("profiles.method", {
        mode,
        profile: selectedId,
        id: selectedFile,
      });
      setText(res.method.text);
      setSavedText(res.method.text);
      setBaseText(res.base_text);
    } catch (err) {
      notifyError(err);
    }
  }, [mode, selectedId, selectedFile]);

  useEffect(() => {
    void loadMethod();
  }, [loadMethod]);

  const currentProfile = profiles?.find((p) => p.id === selectedId) ?? null;
  const isBuiltin = Boolean(currentProfile?.builtin);
  const isDiffFromBase = baseText !== undefined && baseText !== text;
  const dirtyMethod = !isBuiltin && text !== savedText;
  const confirmLeaveMethod = async () =>
    !dirtyMethod || (await askConfirm(WORKBENCH_COPY.editor.leave));

  const activate = async (id: string) => {
    setBusy("use");
    try {
      await desktop.workbench("profiles.use", { mode, profile: id });
      setActiveProfile(id);
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy("");
    }
  };

  const fork = async () => {
    if (!forkName.trim() || !selectedId) return;
    const forkBase = currentProfile?.builtin
      ? currentProfile.id
      : (currentProfile?.base ?? currentProfile?.extends ?? "default");
    setBusy("fork");
    try {
      const res = await desktop.workbench("profiles.create", {
        mode,
        name: forkName.trim(),
        base: forkBase,
        overlay: forkOverlay,
      });
      setForkName("");
      setSelectedId(res.profile);
      notify({ tone: "success", text: C.warehouse.forkDone });
      await loadList();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy("");
    }
  };

  const remove = async () => {
    if (!selectedId || isBuiltin) return;
    if (!(await askConfirm(C.warehouse.deleteConfirm))) return;
    setBusy("delete");
    try {
      await desktop.workbench("profiles.delete", { mode, profile: selectedId, confirm: true });
      setSelectedId("");
      await loadList();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy("");
    }
  };

  const saveMethod = async () => {
    if (!selectedId || !selectedFile || isBuiltin) return;
    setBusy("save");
    try {
      await desktop.workbench("profiles.save", {
        mode,
        profile: selectedId,
        id: selectedFile,
        text,
      });
      setSavedText(text);
      notify({ tone: "success", text: C.warehouse.savedMethod });
      await loadDetail();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy("");
    }
  };

  const resetMethod = async () => {
    if (!selectedId || !selectedFile || isBuiltin) return;
    setBusy("reset");
    try {
      await desktop.workbench("profiles.reset", { mode, profile: selectedId, id: selectedFile });
      notify({ tone: "info", text: C.warehouse.resetDone });
      await loadMethod();
      await loadDetail();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="zz-warehouse-grid" data-testid="warehouse-profiles">
      <aside className="zz-warehouse-side">
        <div className="zz-filter-bar" role="tablist">
          <button
            type="button"
            role="tab"
            className="zz-filter-btn"
            aria-pressed={mode === "fanqie"}
            aria-selected={mode === "fanqie"}
            onClick={() => void confirmLeaveMethod().then((ok) => ok && setMode("fanqie"))}
          >
            {C.warehouse.modeFanqie}
          </button>
          <button
            type="button"
            role="tab"
            className="zz-filter-btn"
            aria-pressed={mode === "toutiao"}
            aria-selected={mode === "toutiao"}
            onClick={() => void confirmLeaveMethod().then((ok) => ok && setMode("toutiao"))}
          >
            {C.warehouse.modeToutiao}
          </button>
        </div>

        <section className="zz-panel-box">
          {!profiles ? (
            <Skeleton lines={4} />
          ) : (
            <ul className="zz-source-list">
              {profiles.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    className="zz-source-row"
                    data-active={p.id === selectedId}
                    onClick={() =>
                      void confirmLeaveMethod().then((ok) => ok && setSelectedId(p.id))
                    }
                  >
                    <strong>{p.name || p.id}</strong>
                    <span className="zz-meta-tag">
                      {p.id === activeProfile
                        ? C.warehouse.activeBadge
                        : p.builtin
                          ? p.extends
                            ? C.warehouse.stylePackBadge
                            : C.warehouse.builtinBadge
                          : C.warehouse.userBadge}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <ProfileForkSection
          forkName={forkName}
          overlay={forkOverlay}
          readonly={readonly}
          busy={busy}
          selectedId={selectedId}
          onChangeName={setForkName}
          onChangeOverlay={setForkOverlay}
          onFork={() => void fork()}
        />
      </aside>

      <div className="zz-warehouse-main">
        {currentProfile ? (
          <>
            <header className="zz-warehouse-bar">
              <div>
                <h2>{currentProfile.name || currentProfile.id}</h2>
                <div className="zz-row">
                  <span className="zz-muted">
                    {currentProfile.builtin ? C.warehouse.builtinBadge : C.warehouse.userBadge}
                  </span>
                  {currentProfile.extends ? (
                    <span className="zz-meta-tag">
                      {C.warehouse.overlayBadge(currentProfile.extends)}
                    </span>
                  ) : null}
                  {currentProfile.note ? (
                    <span className="zz-muted">{currentProfile.note}</span>
                  ) : null}
                </div>
              </div>
              <div className="zz-row">
                {currentProfile.id !== activeProfile ? (
                  <Button
                    size="sm"
                    variant="primary"
                    loading={busy === "use"}
                    disabled={readonly}
                    onClick={() => void activate(currentProfile.id)}
                  >
                    <Check size={13} aria-hidden="true" />
                    {C.warehouse.useProfile}
                  </Button>
                ) : null}
                {!isBuiltin ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    loading={busy === "delete"}
                    disabled={readonly}
                    onClick={() => void remove()}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                    {C.warehouse.deleteProfile}
                  </Button>
                ) : null}
              </div>
            </header>

            <div className="zz-profile-workspace">
              <ul className="zz-method-list" aria-label={C.warehouse.filesTitle}>
                {files.map((file) => (
                  <li key={file.id}>
                    <button
                      type="button"
                      className="zz-source-row"
                      data-active={file.id === selectedFile}
                      onClick={() =>
                        void confirmLeaveMethod().then((ok) => ok && setSelectedFile(file.id))
                      }
                    >
                      <span>{file.id}</span>
                      {file.modified ? (
                        <span className="zz-meta-tag">{C.warehouse.modifiedBadge}</span>
                      ) : null}
                    </button>
                  </li>
                ))}
              </ul>

              <ProfileMethodEditor
                selectedFile={selectedFile}
                isDiffFromBase={isDiffFromBase}
                viewMode={viewMode}
                isBuiltin={isBuiltin}
                readonly={readonly}
                busy={busy}
                text={text}
                onChangeViewMode={setViewMode}
                onChangeText={setText}
                onReset={() => void resetMethod()}
                onSave={() => void saveMethod()}
              />
            </div>
          </>
        ) : (
          <Skeleton lines={8} />
        )}
      </div>
    </div>
  );
}
