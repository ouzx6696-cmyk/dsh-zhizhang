import React from "react";
import { Copy, RotateCcw, Save } from "lucide-react";
import { DESKTOP_COPY } from "@zhizhang/ui/copy";
import { Button } from "@zhizhang/ui/primitives";
import { MarkdownPreview } from "./MarkdownPreview";

const C = DESKTOP_COPY;
export type MethodViewMode = "edit" | "split" | "preview";

export function ProfileMethodEditor({
  selectedFile,
  isDiffFromBase,
  viewMode,
  isBuiltin,
  readonly,
  busy,
  text,
  onChangeViewMode,
  onChangeText,
  onReset,
  onSave,
}: {
  selectedFile: string;
  isDiffFromBase: boolean;
  viewMode: MethodViewMode;
  isBuiltin: boolean;
  readonly: boolean;
  busy: string;
  text: string;
  onChangeViewMode: (next: MethodViewMode) => void;
  onChangeText: (next: string) => void;
  onReset: () => void;
  onSave: () => void;
}) {
  return (
    <div className="zz-method-editor">
      <header className="zz-method-editor__bar">
        <strong>{selectedFile}</strong>
        {isDiffFromBase ? <span className="zz-muted">{C.warehouse.baseDiffHint}</span> : null}
        <div className="zz-row">
          <div className="zz-filter-bar" role="group">
            {(
              [
                ["edit", C.warehouse.modeEdit],
                ["split", C.warehouse.modeSplit],
                ["preview", C.warehouse.modePreview],
              ] as const
            ).map(([modeId, label]) => (
              <button
                key={modeId}
                type="button"
                className="zz-filter-btn"
                aria-pressed={viewMode === modeId}
                onClick={() => onChangeViewMode(modeId)}
              >
                {label}
              </button>
            ))}
          </div>
          {!isBuiltin ? (
            <>
              <Button
                size="sm"
                variant="ghost"
                loading={busy === "reset"}
                disabled={readonly}
                onClick={onReset}
              >
                <RotateCcw size={13} aria-hidden="true" />
                {C.warehouse.resetMethod}
              </Button>
              <Button
                size="sm"
                variant="primary"
                loading={busy === "save"}
                disabled={readonly}
                onClick={onSave}
              >
                <Save size={13} aria-hidden="true" />
                {C.warehouse.saveMethod}
              </Button>
            </>
          ) : null}
        </div>
      </header>
      <div className="zz-method-editor__body" data-mode={viewMode}>
        {viewMode !== "preview" ? (
          <textarea
            className="zz-method-textarea"
            value={text}
            readOnly={isBuiltin || readonly}
            onChange={(e) => onChangeText(e.target.value)}
          />
        ) : null}
        {viewMode !== "edit" ? (
          <div className="zz-method-editor__preview">
            <MarkdownPreview
              content={selectedFile.endsWith(".json") ? `\`\`\`json\n${text}\n\`\`\`` : text}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function ProfileForkSection({
  forkName,
  overlay,
  readonly,
  busy,
  selectedId,
  onChangeName,
  onChangeOverlay,
  onFork,
}: {
  forkName: string;
  overlay: boolean;
  readonly: boolean;
  busy: string;
  selectedId: string;
  onChangeName: (next: string) => void;
  onChangeOverlay: (next: boolean) => void;
  onFork: () => void;
}) {
  return (
    <section className="zz-panel-box">
      <h3>{C.warehouse.forkProfile}</h3>
      <input
        type="text"
        className="zz-input"
        value={forkName}
        disabled={readonly || busy !== ""}
        placeholder={C.warehouse.forkNamePlaceholder}
        onChange={(e) => onChangeName(e.target.value)}
      />
      <label className="zz-workflow__opt">
        <span>{C.warehouse.forkOverlayLabel}</span>
        <input
          type="checkbox"
          data-testid="profile-fork-overlay"
          checked={overlay}
          disabled={readonly || busy !== ""}
          onChange={(e) => onChangeOverlay(e.target.checked)}
        />
      </label>
      <Button
        size="sm"
        loading={busy === "fork"}
        disabled={readonly || !forkName.trim() || !selectedId}
        onClick={onFork}
      >
        <Copy size={13} aria-hidden="true" />
        {C.warehouse.forkSubmit}
      </Button>
    </section>
  );
}
