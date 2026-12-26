import { InkLandscape } from "../shell/InkLandscape";
import { TrialDraft } from "./TrialDraft";
import { SkillExchangeDialog } from "./SkillExchangeDialog";
import React, { useMemo, useState } from "react";
import { ArrowRight, BookOpen, FileText, Library, Plus, Search, Settings2 } from "lucide-react";
import { COPY, DESKTOP_COPY } from "@zhizhang/ui/copy";
import { Badge, Brand, Button, Empty } from "@zhizhang/ui/primitives";
import { statusLabel } from "@zhizhang/ui/status";
import type { TargetItem } from "../../../shared/views";
import { openSettings, select, startCreate } from "../../state/controller";
import { desktopStore, sameTarget, useDesktop } from "../../state/store";
import { run } from "../../format";

const C = DESKTOP_COPY;
const EMPTY_RECENT: readonly TargetItem[] = [];
type ModeFilter = "all" | "work" | "article";

function openTarget(item: TargetItem) {
  run(async () => {
    await select(item.target);
  });
}

function WorkStats({ item, separator = false }: { item: TargetItem; separator?: boolean }) {
  if (
    item.chapterCount === undefined ||
    item.finalCount === undefined ||
    item.wordCount === undefined
  ) {
    return <span className="zz-hub-card__alert">{C.hub.statsUnavailable}</span>;
  }
  return (
    <>
      <span>{C.hub.chaptersCount(item.chapterCount, item.finalCount)}</span>
      {separator ? <span>·</span> : null}
      <span>{C.hub.wordsLabel(item.wordCount)}</span>
    </>
  );
}

function FinalProgress({ item }: { item: TargetItem }) {
  const { chapterCount, finalCount } = item;
  if (item.kind !== "work" || !chapterCount || finalCount === undefined) return null;
  return (
    <progress
      className="zz-hub-progress"
      aria-label={C.hub.progress(finalCount, chapterCount)}
      max={chapterCount}
      value={finalCount}
    />
  );
}

function ProjectCard({ item, active }: { item: TargetItem; active: boolean }) {
  const isWork = item.kind === "work";
  return (
    <button
      type="button"
      className="zz-hub-card"
      data-testid="hub-card"
      data-kind={item.kind}
      aria-current={active ? "true" : undefined}
      data-active={active}
      onClick={() => openTarget(item)}
    >
      <div className="zz-hub-card__head">
        <span className="zz-hub-card__kind">
          {isWork ? (
            <BookOpen size={14} aria-hidden="true" />
          ) : (
            <FileText size={14} aria-hidden="true" />
          )}
          {isWork ? C.topbar.works : item.genre || C.topbar.articles}
        </span>
        {item.status ? (
          <span className="zz-hub-card__meta">{statusLabel("toutiao", item.status)}</span>
        ) : item.scale || item.profile ? (
          <span className="zz-hub-card__meta">
            {[
              item.scale ? C.hub.scaleLabel(item.scale) : "",
              item.profile ? C.hub.profileTag(item.profile) : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        ) : null}
      </div>
      <strong className="zz-hub-card__title">{item.label}</strong>
      {item.premise ? <span className="zz-hub-card__premise">{item.premise}</span> : null}
      <div className="zz-hub-card__foot">
        {isWork ? (
          <>
            <WorkStats item={item} />
            {item.pendingBible ? (
              <span className="zz-hub-card__alert">{C.hub.pendingBadge(item.pendingBible)}</span>
            ) : null}
          </>
        ) : (
          <>
            {item.qaScore !== undefined ? <span>{C.hub.qaBadge(item.qaScore)}</span> : null}
            {item.updated ? <span>{item.updated.slice(0, 10)}</span> : null}
          </>
        )}
      </div>
      <FinalProgress item={item} />
    </button>
  );
}

/** 工作区项目总览 Hub：聚合长篇作品、头条文章、累计统计与快捷操作。 */
export function ProjectHub() {
  const workspace = useDesktop((s) => s.workspace);
  const targets = useDesktop((s) => s.targets);
  const selected = useDesktop((s) => s.selected);
  const recent = useDesktop((s) => s.app?.recent ?? EMPTY_RECENT);
  const lead =
    targets.find((t) => sameTarget(t.target, selected?.target)) ??
    targets.find((t) => sameTarget(t.target, recent[0]?.target)) ??
    recent[0];
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ModeFilter>("all");
  const [exchangeMode, setExchangeMode] = useState<"import" | "export" | null>(null);

  const works = useMemo(() => targets.filter((t) => t.kind === "work"), [targets]);
  const articles = useMemo(() => targets.filter((t) => t.kind === "article"), [targets]);
  const totalWords = useMemo(
    () => works.reduce((sum, item) => sum + (item.wordCount ?? 0), 0),
    [works],
  );
  const exportTarget = useMemo(() => {
    if (selected?.kind === "work") return selected.target.path;
    if (lead?.kind === "work") return lead.target.path;
    return works[0]?.target.path;
  }, [selected, lead, works]);
  const totalPending = useMemo(
    () => works.reduce((sum, item) => sum + (item.pendingBible ?? 0), 0),
    [works],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return targets.filter((item) => {
      if (filter !== "all" && item.kind !== filter) return false;
      if (!q) return true;
      return (
        item.label.toLowerCase().includes(q) ||
        (item.premise ?? "").toLowerCase().includes(q) ||
        (item.genre ?? "").toLowerCase().includes(q) ||
        (item.status ?? "").toLowerCase().includes(q)
      );
    });
  }, [targets, filter, query]);

  if (!workspace?.configured) {
    return (
      <div className="zz-empty-page" data-testid="welcome">
        <Brand label={COPY["app.name"]} className="zz-brand--lg" />
        <h1>{C.shell.welcomeTitle}</h1>
        <p>{C.shell.welcomeSetup}</p>
        <div className="zz-row">
          <TrialDraft />
          <Button variant="primary" onClick={() => openSettings("workspace")}>
            {C.hub.openSettings}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <main className="zz-hub" data-testid="project-hub" aria-label={C.hub.title}>
      <div className="zz-hub__inner">
        <header className="zz-hub__header">
          <div>
            <h1>{C.hub.title}</h1>
            <p className="zz-muted">{C.hub.subtitle}</p>
          </div>
          <div className="zz-row">
            <TrialDraft />
            <Button
              variant="ghost"
              data-testid="hub-import-skill-library"
              onClick={() => setExchangeMode("import")}
            >
              导入技能书库
            </Button>
            {exportTarget ? (
              <Button
                variant="ghost"
                data-testid="hub-export-skill-library"
                onClick={() => setExchangeMode("export")}
              >
                导出技能书库
              </Button>
            ) : null}
            <Button
              variant="ghost"
              data-testid="hub-open-warehouse"
              onClick={() => desktopStore.set({ route: { kind: "library" } })}
            >
              <Library size={15} aria-hidden="true" />
              {C.hub.openWarehouse}
            </Button>
            <Button
              variant="ghost"
              data-testid="welcome-new-article"
              onClick={() => startCreate("toutiao")}
            >
              <Plus size={15} aria-hidden="true" />
              {C.create.newArticle}
            </Button>
            <Button
              variant="primary"
              data-testid="welcome-new-work"
              onClick={() => startCreate("fanqie")}
            >
              <Plus size={15} aria-hidden="true" />
              {C.create.newWork}
            </Button>
          </div>
        </header>

        {lead ? (
          <section className="zz-hub__section">
            <h2 className="zz-hub__section-title">{C.hub.recentTitle}</h2>
            <button
              type="button"
              className="zz-hub-resume"
              data-testid="hub-resume"
              onClick={() => openTarget(lead)}
            >
              <InkLandscape />
              <span className="zz-hub-resume__body">
                <span className="zz-hub-resume__eyebrow">
                  <Badge size="xs" tone="neutral">
                    {lead.kind === "work" ? C.topbar.works : lead.genre || C.topbar.articles}
                  </Badge>
                  {lead.profile ? <span>{C.hub.profileTag(lead.profile)}</span> : null}
                  {lead.pendingBible ? (
                    <Badge size="xs" tone="warn">
                      {C.hub.pendingBadge(lead.pendingBible)}
                    </Badge>
                  ) : null}
                </span>
                <strong className="zz-hub-resume__title">{lead.label}</strong>
                {lead.premise ? (
                  <span className="zz-hub-resume__premise">{lead.premise}</span>
                ) : null}
                <span className="zz-hub-resume__meta">
                  {lead.kind === "work" ? (
                    <WorkStats item={lead} separator />
                  ) : lead.updated ? (
                    <span>{lead.updated.slice(0, 10)}</span>
                  ) : null}
                </span>
              </span>
              <span className="zz-hub-resume__cta">
                {C.hub.resumeCta}
                <ArrowRight size={13} aria-hidden="true" />
              </span>
            </button>
          </section>
        ) : null}

        <section className="zz-hub__section">
          <div className="zz-hub__toolbar">
            <div className="zz-hub__search">
              <Search size={14} aria-hidden="true" />
              <input
                type="search"
                value={query}
                aria-label={C.hub.searchPlaceholder}
                placeholder={C.hub.searchPlaceholder}
                data-testid="hub-search"
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <div className="zz-filter-bar" role="group" aria-label={C.topbar.views}>
              {(
                [
                  ["all", C.hub.filterAll],
                  ["work", C.hub.filterWork],
                  ["article", C.hub.filterArticle],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className="zz-filter-btn"
                  aria-pressed={filter === id}
                  data-testid={`hub-filter-${id}`}
                  onClick={() => setFilter(id)}
                >
                  {label}
                </button>
              ))}
            </div>
            <Button size="sm" variant="ghost" onClick={() => openSettings("workspace")}>
              <Settings2 size={14} aria-hidden="true" />
              {C.hub.openSettings}
            </Button>
          </div>

          <span className="zz-hub__results" role="status">
            {C.hub.count(filtered.length)}
          </span>
          {filtered.length > 0 ? (
            <div className="zz-hub__grid" data-testid="hub-grid">
              {filtered.map((item) => (
                <ProjectCard
                  key={`${item.target.mode}:${item.target.path}`}
                  item={item}
                  active={sameTarget(item.target, selected?.target)}
                />
              ))}
            </div>
          ) : targets.length ? (
            <div className="zz-hub__reset">
              <Empty title={C.hub.emptyTitle} description={C.hub.emptyHint} />
              <Button
                onClick={() => {
                  setFilter("all");
                  setQuery("");
                }}
              >
                {C.hub.reset}
              </Button>
            </div>
          ) : (
            <Empty title={C.hub.firstTitle} description={C.hub.firstHint} />
          )}
        </section>

        <section className="zz-hub__stats" aria-label={C.hub.title}>
          <div className="zz-hub-stat">
            <span>{C.hub.statWorks}</span>
            <strong>{works.length}</strong>
          </div>
          <div className="zz-hub-stat">
            <span>{C.hub.statArticles}</span>
            <strong>{articles.length}</strong>
          </div>
          <div className="zz-hub-stat">
            <span>
              {works.some((w) => w.wordCount === undefined) ? C.hub.partialWords : C.hub.statWords}
            </span>
            <strong>
              {works.length && works.every((w) => w.wordCount === undefined)
                ? "—"
                : totalWords.toLocaleString("zh-CN")}
            </strong>
          </div>
          <div className="zz-hub-stat">
            <span>
              {works.some((w) => w.pendingBible === undefined)
                ? C.hub.partialPending
                : C.hub.statPending}
            </span>
            <strong>
              {works.length && works.every((w) => w.pendingBible === undefined)
                ? "—"
                : totalPending}
            </strong>
          </div>
        </section>
        {exchangeMode ? (
          <SkillExchangeDialog
            mode={exchangeMode}
            workPath={exportTarget}
            onClose={() => setExchangeMode(null)}
          />
        ) : null}
      </div>
    </main>
  );
}
