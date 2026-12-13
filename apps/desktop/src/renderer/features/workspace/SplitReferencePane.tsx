import React, { useState } from "react";
import { Layers, X } from "lucide-react";
import { COPY, DESKTOP_COPY } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Button, IconButton } from "@zhizhang/ui/primitives";
import { statusLabel } from "@zhizhang/ui/status";
import type { ArticleRowView } from "@zhizhang/toutiao/view";
import { navigate } from "../../state/controller";
import { desktop } from "../../state/desktop";
import { desktopStore } from "../../state/store";
import { notifyError, run } from "../../format";

const C = DESKTOP_COPY;

export function ToutiaoSplitReference({
  embedded = false,
  articleDir,
  row,
  draftTitle,
  readonly,
}: {
  embedded?: boolean;
  articleDir: string;
  row: ArticleRowView;
  draftTitle: string;
  readonly: boolean;
}) {
  const [content, setContent] = useState("");
  const [busy, setBusy] = useState(false);
  const [addedCount, setAddedCount] = useState(0);

  const registerSource = async () => {
    const trimmed = content.trim();
    if (!trimmed) return;
    setBusy(true);
    try {
      const sourceId = `src-${Date.now().toString(36)}`;
      await desktop.workbench("toutiao.source.register", {
        articleDir,
        sourceId,
        kind: "paste",
        content: trimmed,
      });
      setContent("");
      setAddedCount((n) => n + 1);
      notify({ tone: "success", text: C.split.sourceAdded });
    } catch (error) {
      notifyError(error);
    } finally {
      setBusy(false);
    }
  };

  const shownTitle = draftTitle || row.title || "";
  return (
    <aside
      className={embedded ? "zz-split-ref zz-companion--embedded" : "zz-split-ref"}
      data-testid="split-reference-toutiao"
      aria-label={C.split.toutiaoTitle}
    >
      <header className="zz-split-ref__head">
        <h3>{C.split.toutiaoTitle}</h3>
        <div className="zz-split-ref__links">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => run(() => navigate({ kind: "library" }))}
          >
            <Layers size={13} aria-hidden="true" />
            {C.split.openWarehouse}
          </Button>
          {!embedded ? (
            <IconButton
              size="xs"
              variant="ghost"
              label={COPY.close}
              icon={<X size={14} />}
              onClick={() => desktopStore.set({ splitRefOpen: false })}
            />
          ) : null}
        </div>
      </header>
      <div className="zz-split-ref__body">
        <section className="zz-split-ref__section">
          <h4>{C.split.cardTitle}</h4>
          <dl className="zz-kv">
            <div>
              <dt>{C.split.genreLabel}</dt>
              <dd>{row.genre || "—"}</dd>
            </div>
            <div>
              <dt>{C.split.statusLabel}</dt>
              <dd>{statusLabel("toutiao", row.status)}</dd>
            </div>
            <div>
              <dt>{C.split.qaLabel}</dt>
              <dd className="zz-tabular">{row.qaScore ?? "—"}</dd>
            </div>
          </dl>
          {shownTitle ? (
            <p className="zz-muted zz-tabular">{C.split.titleChars(shownTitle.length)}</p>
          ) : null}
        </section>
        <section className="zz-split-ref__section">
          <h4>
            {C.split.sourcesTitle}
            {addedCount > 0 ? ` (+${addedCount})` : ""}
          </h4>
          <textarea
            className="zz-textarea"
            rows={5}
            value={content}
            disabled={readonly || busy}
            placeholder={C.split.addSourcePlaceholder}
            onChange={(e) => setContent(e.target.value)}
          />
          <Button
            size="sm"
            variant="primary"
            loading={busy}
            disabled={readonly || !content.trim()}
            onClick={() => void registerSource()}
          >
            {C.split.addSourceBtn}
          </Button>
        </section>
      </div>
    </aside>
  );
}
