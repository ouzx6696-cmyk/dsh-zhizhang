import React, { useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, Compass, FileText, Search, Sparkles, Zap } from "lucide-react";
import { DESKTOP_COPY } from "@zhizhang/ui/copy";
import { Kbd } from "@zhizhang/ui/primitives";
import type { SkillSummaryView } from "../../../shared/contract/index.js";
import { isImeEvent } from "../../app/useShortcuts";
import {
  dispatchSkill,
  modelReady,
  openActReadForPosition,
  openDock,
  openSettings,
  select,
  setCognitivePhase,
  startCreate,
  navigate,
} from "../../state/controller";
import { openInspector, toggleDock, toggleShelf } from "../../state/layout";
import { getCachedSkills } from "../../state/resourceCache";
import { desktopStore, useDesktop } from "../../state/store";
import { run } from "../../format";

const C = DESKTOP_COPY;

type PaletteKind = "skill" | "view" | "chapter" | "target" | "action";

interface PaletteItem {
  id: string;
  kind: PaletteKind;
  group: string;
  label: string;
  detail?: string;
  shortcut?: string;
  action: () => void;
}

function PaletteIcon({ kind }: { kind: PaletteKind }) {
  if (kind === "skill") return <Sparkles size={14} aria-hidden="true" />;
  if (kind === "view") return <Compass size={14} aria-hidden="true" />;
  if (kind === "chapter") return <FileText size={14} aria-hidden="true" />;
  if (kind === "target") return <BookOpen size={14} aria-hidden="true" />;
  return <Zap size={14} aria-hidden="true" />;
}

function highlightMatch(text: string, query: string): React.ReactNode {
  const q = query.trim();
  if (!q) return text;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="zz-palette__mark">{text.slice(idx, idx + q.length)}</mark>
      {text.slice(idx + q.length)}
    </>
  );
}

/** 全局命令面板（Ctrl/Cmd+K）：快速触发 / Skill 技能、跳转作品、章节、视图与核心动作。 */
export function CommandPalette() {
  const open = useDesktop((s) => s.paletteOpen);
  const targets = useDesktop((s) => s.targets);
  const selected = useDesktop((s) => s.selected);
  const chapters = useDesktop((s) => s.chapters);
  const settings = useDesktop((s) => s.settings);
  const [skills, setSkills] = useState<SkillSummaryView[]>([]);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);

  const close = () => {
    desktopStore.set({ paletteOpen: false });
    const prev = prevFocusRef.current;
    prevFocusRef.current = null;
    if (prev && prev.isConnected) requestAnimationFrame(() => prev.focus());
  };

  useEffect(() => {
    if (!open) return;
    prevFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery("");
    setActiveIndex(0);
    requestAnimationFrame(() => inputRef.current?.focus());
    if (selected) {
      getCachedSkills(selected.target.mode)
        .then((res) => setSkills(res.skills.filter((s) => s.enabled !== false)))
        .catch(() => setSkills([]));
    } else {
      setSkills([]);
    }
  }, [open, selected]);

  const items = useMemo<PaletteItem[]>(() => {
    if (!open) return [];
    const out: PaletteItem[] = [];
    if (selected && modelReady(settings)) {
      for (const skill of skills) {
        out.push({
          id: `skill-${skill.id}`,
          kind: "skill",
          group: C.palette.groupSkills,
          label: `/${skill.command} · ${skill.name}`,
          detail: skill.description,
          action: () => {
            void run(() => dispatchSkill(`/${skill.command} ${skill.description}`, skill.id));
          },
        });
      }
    }
    out.push(
      {
        id: "view-hub",
        kind: "view",
        group: C.palette.groupViews,
        label: C.topbar.viewHub,
        action: () => run(() => navigate({ kind: "hub" })),
      },
      {
        id: "view-warehouse",
        kind: "view",
        group: C.palette.groupViews,
        label: C.topbar.viewWarehouse,
        action: () => run(() => navigate({ kind: "library" })),
      },
    );
    if (selected) {
      out.push(
        {
          id: "view-writing",
          kind: "view",
          group: C.palette.groupViews,
          label: C.topbar.viewWriting,
          action: () => run(() => navigate({ kind: "writing" })),
        },
        {
          id: "view-board",
          kind: "view",
          group: C.palette.groupViews,
          label: selected.target.mode === "toutiao" ? C.topbar.viewLedger : C.topbar.viewBoard,
          action: () => run(() => navigate({ kind: "board" })),
        },
      );
      if (selected.target.mode === "fanqie") {
        out.push({
          id: "view-bible",
          kind: "view",
          group: C.palette.groupViews,
          label: C.topbar.viewBible,
          action: () => run(() => navigate({ kind: "bible" })),
        });
        if (chapters.length > 0) {
          out.push({
            id: "view-act-read",
            kind: "view",
            group: C.palette.groupViews,
            label: C.palette.actionActRead,
            action: () => {
              const curCh = desktopStore.get().focus.chapter;
              const position = chapters.find((c) => c.id === curCh)?.position;
              void run(() => openActReadForPosition(selected.target.path, position ?? 1));
            },
          });
        }
        out.push(
          {
            id: "act-writing-profile",
            kind: "action",
            group: C.palette.groupActions,
            label: C.outlineBoard.writing.title,
            action: () => desktopStore.set({ writingProfileOpen: true }),
          },
          {
            id: "act-preflight",
            kind: "action",
            group: C.palette.groupActions,
            label: C.palette.actionPreflight,
            action: () => openInspector("preflight"),
          },
          {
            id: "phase-plan",
            kind: "action",
            group: C.palette.groupActions,
            label: C.palette.actionPhasePlan,
            action: () => {
              setCognitivePhase("plan");
              openDock();
            },
          },
          {
            id: "phase-write",
            kind: "action",
            group: C.palette.groupActions,
            label: C.palette.actionPhaseWrite,
            action: () => {
              setCognitivePhase("write");
              openDock();
            },
          },
          {
            id: "phase-edit",
            kind: "action",
            group: C.palette.groupActions,
            label: C.palette.actionPhaseEdit,
            action: () => {
              setCognitivePhase("edit");
              openDock();
            },
          },
        );
      }
    }
    for (const ch of chapters) {
      out.push({
        id: `ch-${ch.id}`,
        kind: "chapter",
        group: C.palette.groupChapters,
        label: ch.title || ch.id,
        detail: ch.id,
        action: () => run(() => navigate({ kind: "writing", chapterId: ch.id })),
      });
    }
    for (const t of targets) {
      out.push({
        id: `target-${t.target.mode}-${t.target.path}`,
        kind: "target",
        group: C.palette.groupTargets,
        label: t.label,
        detail: t.kind === "work" ? C.topbar.works : C.topbar.articles,
        action: () => run(() => select(t.target)),
      });
    }
    out.push(
      {
        id: "act-new-work",
        kind: "action",
        group: C.palette.groupActions,
        label: C.palette.actionNewWork,
        action: () => startCreate("fanqie"),
      },
      {
        id: "act-new-article",
        kind: "action",
        group: C.palette.groupActions,
        label: C.palette.actionNewArticle,
        action: () => startCreate("toutiao"),
      },
      {
        id: "act-zen",
        kind: "action",
        group: C.palette.groupActions,
        label: C.palette.actionZen,
        shortcut: C.rail.focusShortcut,
        action: () => {
          const cur = desktopStore.get();
          if (!cur.selected || cur.route.kind === "hub" || cur.route.kind === "library") return;
          desktopStore.set((s) => ({ zenMode: !s.zenMode }));
        },
      },
      {
        id: "act-shelf",
        kind: "action",
        group: C.palette.groupActions,
        label: C.palette.actionShelf,
        action: () => toggleShelf(),
      },
      {
        id: "act-dock",
        kind: "action",
        group: C.palette.groupActions,
        label: C.palette.actionDock,
        action: () => toggleDock(),
      },
      {
        id: "act-settings",
        kind: "action",
        group: C.palette.groupActions,
        label: C.palette.actionSettings,
        action: () => openSettings(),
      },
    );
    const q = query.trim().toLowerCase();
    if (!q) return out;
    return out.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        (item.detail ?? "").toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q),
    );
  }, [open, targets, selected, chapters, skills, settings, query]);

  if (!open) return null;

  const visibleItems = items.slice(0, 60);
  const safeIndex = Math.min(activeIndex, Math.max(0, visibleItems.length - 1));
  const execute = (item: PaletteItem | undefined) => {
    if (!item) return;
    close();
    item.action();
  };

  return (
    <div
      className="zz-palette-backdrop"
      data-testid="command-palette"
      role="dialog"
      aria-modal="true"
      aria-label={C.palette.label}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="zz-palette">
        <div className="zz-palette__input-row">
          <Search size={15} aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            className="zz-palette__input"
            data-testid="palette-input"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={true}
            aria-controls="zz-palette-list"
            aria-activedescendant={
              visibleItems.length ? "zz-palette-option-" + safeIndex : undefined
            }
            aria-label={C.palette.label}
            placeholder={C.palette.placeholder}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(event) => {
              if (isImeEvent(event)) return;
              if (event.key === "Escape") {
                event.preventDefault();
                close();
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                setActiveIndex((idx) =>
                  visibleItems.length ? (idx + 1) % visibleItems.length : 0,
                );
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActiveIndex((idx) =>
                  visibleItems.length ? (idx - 1 + visibleItems.length) % visibleItems.length : 0,
                );
              } else if (event.key === "Enter") {
                event.preventDefault();
                execute(visibleItems[safeIndex]);
              } else if (event.key === "Tab") {
                event.preventDefault();
              }
            }}
          />
        </div>
        <ul
          id="zz-palette-list"
          className="zz-palette__list"
          role="listbox"
          aria-label={C.palette.label}
        >
          {visibleItems.length ? (
            visibleItems.map((item, idx) => {
              const showHeading = idx === 0 || visibleItems[idx - 1].group !== item.group;
              return (
                <React.Fragment key={item.id}>
                  {showHeading ? (
                    <li className="zz-palette__heading" role="presentation">
                      {item.group}
                    </li>
                  ) : null}
                  <li role="none">
                    <button
                      type="button"
                      role="option"
                      id={"zz-palette-option-" + idx}
                      tabIndex={-1}
                      aria-selected={idx === safeIndex}
                      className="zz-palette__item"
                      data-active={idx === safeIndex}
                      data-testid={`palette-item-${item.id}`}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => execute(item)}
                    >
                      <span className="zz-palette__icon">
                        <PaletteIcon kind={item.kind} />
                      </span>
                      <span className="zz-palette__label">{highlightMatch(item.label, query)}</span>
                      {item.detail ? (
                        <span className="zz-palette__detail">{item.detail}</span>
                      ) : null}
                      {item.shortcut ? <Kbd>{item.shortcut}</Kbd> : null}
                    </button>
                  </li>
                </React.Fragment>
              );
            })
          ) : (
            <li className="zz-palette__empty" role="presentation">
              {C.palette.empty}
            </li>
          )}
        </ul>
        <footer className="zz-palette__foot">
          {items.length > visibleItems.length
            ? C.palette.moreHint(visibleItems.length, items.length)
            : C.palette.shortcutHint}
        </footer>
      </div>
    </div>
  );
}
