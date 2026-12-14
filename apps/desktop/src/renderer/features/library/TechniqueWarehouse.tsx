import { moveTabFocus } from "../../state/tab-navigation";
import React, { useState } from "react";
import { DESKTOP_COPY } from "@zhizhang/ui/copy";
import { LibraryPanel } from "./LibraryPanel";
import { SkillsPanel } from "./SkillsPanel";
import { StyleLearningPanel } from "./StyleLearningPanel";
import { TechniqueEditorPanel } from "./TechniqueEditorPanel";

const C = DESKTOP_COPY;
type WarehouseTab = "skills" | "library" | "learning" | "editor";

/** 技能与技法库：标准 SKILL.md 技能包、拆书参考卡管理、风格学习与技法逻辑编辑器。 */
export function TechniqueWarehouse() {
  const [tab, setTab] = useState<WarehouseTab>("skills");
  const [editorTarget, setEditorTarget] = useState<{ sourceId: string; cardId: string }>({
    sourceId: "",
    cardId: "",
  });

  const openEditor = (sourceId: string, cardId = "") => {
    setEditorTarget({ sourceId, cardId });
    setTab("editor");
  };

  return (
    <main
      className="zz-center-page zz-warehouse"
      data-testid="technique-warehouse"
      aria-label={C.warehouse.title}
    >
      <header className="zz-page-head">
        <div>
          <h1>{C.warehouse.title}</h1>
          <p className="zz-muted">{C.warehouse.subtitle}</p>
        </div>
      </header>

      <nav
        className="zz-page-tabs"
        role="tablist"
        aria-label={C.warehouse.title}
        onKeyDown={moveTabFocus}
      >
        <button
          type="button"
          role="tab"
          className="zz-page-tab"
          aria-selected={tab === "skills"}
          tabIndex={tab === "skills" ? 0 : -1}
          data-testid="warehouse-tab-skills"
          onClick={() => setTab("skills")}
        >
          {C.warehouse.tabSkills}
        </button>
        <button
          type="button"
          role="tab"
          className="zz-page-tab"
          aria-selected={tab === "library"}
          tabIndex={tab === "library" ? 0 : -1}
          data-testid="warehouse-tab-library"
          onClick={() => setTab("library")}
        >
          {C.warehouse.tabLibrary}
        </button>
        <button
          type="button"
          role="tab"
          className="zz-page-tab"
          aria-selected={tab === "learning"}
          tabIndex={tab === "learning" ? 0 : -1}
          data-testid="warehouse-tab-learning"
          onClick={() => setTab("learning")}
        >
          {C.warehouse.tabLearning}
        </button>
        <button
          type="button"
          role="tab"
          className="zz-page-tab"
          aria-selected={tab === "editor"}
          tabIndex={tab === "editor" ? 0 : -1}
          data-testid="warehouse-tab-editor"
          onClick={() => setTab("editor")}
        >
          {C.warehouse.tabEditor}
        </button>
      </nav>

      {tab === "skills" ? (
        <SkillsPanel />
      ) : tab === "library" ? (
        <LibraryPanel onOpenEditor={openEditor} />
      ) : tab === "learning" ? (
        <StyleLearningPanel />
      ) : (
        <TechniqueEditorPanel
          initialSourceId={editorTarget.sourceId}
          initialCardId={editorTarget.cardId}
        />
      )}
    </main>
  );
}
