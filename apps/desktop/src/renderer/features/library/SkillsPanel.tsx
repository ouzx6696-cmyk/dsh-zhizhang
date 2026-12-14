import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Copy, Power, Save, Sparkles, Trash2 } from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Button, Empty, Segmented, Skeleton } from "@zhizhang/ui/primitives";
import { useRequestGuard } from "@zhizhang/ui/use-request-guard";
import type {
  SkillDetailView,
  SkillDiagnosticView,
  SkillSummaryView,
  StylePackView,
} from "../../../shared/contract/index.js";
import type { Mode } from "../../../shared/views";
import { askConfirm } from "../../state/confirm";
import { saveSettings } from "../../state/controller";
import { desktop } from "../../state/desktop";
import { getCachedSkills } from "../../state/resourceCache";
import { useDesktop } from "../../state/store";
import { notifyError } from "../../format";
import { SkillImportControls } from "./SkillImportControls";

const FRONTMATTER_RE = /^(?:\uFEFF)?---\r?\n[\s\S]*?\r?\n---\r?\n?/;

function splitFrontmatter(raw: string): { frontmatter: string; body: string } {
  const match = FRONTMATTER_RE.exec(raw);
  if (!match) return { frontmatter: "", body: raw };
  return { frontmatter: match[0], body: raw.slice(match[0].length) };
}

/** 标准 SKILL.md 技能与垂直风格包管理面板（展示结构化元信息，正文区专注编辑说明正文）。 */
export function SkillsPanel() {
  const readonly = useDesktop((s) => Boolean(s.workspace?.readonly));
  const skillsRev = useDesktop((s) => s.revisions.skills);
  const settings = useDesktop((s) => s.settings);
  const [mode, setMode] = useState<Mode>("fanqie");
  const [skills, setSkills] = useState<SkillSummaryView[] | null>(null);
  const [styles, setStyles] = useState<StylePackView[]>([]);
  const [diagnostics, setDiagnostics] = useState<SkillDiagnosticView[]>([]);
  const [activeId, setActiveId] = useState("");
  const [detail, setDetail] = useState<SkillDetailView | null>(null);
  const [draft, setDraft] = useState("");
  const [forkId, setForkId] = useState("");
  const [busy, setBusy] = useState("");

  const listGuard = useRequestGuard(mode);
  const detailGuard = useRequestGuard(`${mode}:${activeId}`);

  const loadList = useCallback(async () => {
    const isCurrent = listGuard();
    try {
      const res = await getCachedSkills(mode);
      if (!isCurrent()) return;
      setSkills(res.skills);
      setStyles(res.styles);
      setDiagnostics(res.diagnostics ?? []);
      setActiveId((prev) =>
        prev && res.skills.some((s) => s.id === prev) ? prev : (res.skills[0]?.id ?? ""),
      );
    } catch (err) {
      if (isCurrent()) notifyError(err);
    }
  }, [mode, listGuard]);

  useEffect(() => {
    void loadList();
  }, [loadList, skillsRev]);

  const loadDetail = useCallback(async () => {
    if (!activeId) {
      setDetail(null);
      setDraft("");
      return;
    }
    const isCurrent = detailGuard();
    try {
      const res = await desktop.workbench("skills.get", { mode, skillId: activeId });
      if (!isCurrent()) return;
      setDetail(res);
      setDraft(splitFrontmatter(res.content).body);
    } catch (err) {
      if (isCurrent()) notifyError(err);
    }
  }, [mode, activeId, detailGuard]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail, skillsRev]);

  const saveSkill = async (restore = false) => {
    if (!detail || detail.skill.source !== "user") return;
    setBusy("save");
    try {
      const { frontmatter } = splitFrontmatter(detail.content);
      await desktop.workbench("skills.save", {
        mode,
        skillId: detail.skill.id,
        operation: restore ? "restore" : "edit",
        content: frontmatter ? `${frontmatter}${draft}` : draft,
      });
      notify({ tone: "success", text: C.warehouse.savedSkill });
      await loadDetail();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy("");
    }
  };

  const forkSkill = async () => {
    if (!detail || !forkId.trim()) return;
    setBusy("fork");
    try {
      const targetId = forkId.trim();
      await desktop.workbench("skills.fork", { mode, sourceId: detail.skill.id, targetId });
      setForkId("");
      setActiveId(targetId);
      notify({ tone: "success", text: C.warehouse.forkDone });
      await loadList();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy("");
    }
  };

  const removeSkill = async () => {
    if (!detail || detail.skill.source !== "user") return;
    if (!(await askConfirm(C.warehouse.deleteConfirm))) return;
    setBusy("delete");
    try {
      await desktop.workbench("skills.delete", { mode, skillId: detail.skill.id });
      notify({ tone: "success", text: C.warehouse.deletedSkill });
      setActiveId("");
      await loadList();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy("");
    }
  };

  const toggleSkillEnabled = async (skill: SkillSummaryView) => {
    const curDisabled = settings?.skills?.disabled ?? [];
    const curExtraDirs = settings?.skills?.extraDirs ?? [];
    const currentlyEnabled = skill.enabled !== false;
    const nextDisabled = currentlyEnabled
      ? [...new Set([...curDisabled, skill.id])]
      : curDisabled.filter((id) => id !== skill.id);
    setBusy("toggle");
    try {
      await saveSettings({ skills: { disabled: nextDisabled, extraDirs: curExtraDirs } });
      notify({
        tone: "success",
        text: currentlyEnabled ? C.warehouse.skillDisabledToast : C.warehouse.skillEnabledToast,
      });
      await loadList();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy("");
    }
  };

  const isBuiltin = detail?.skill.source === "builtin";
  const isUserSkill = detail?.skill.source === "user";
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const matching = skills?.filter(
    (skill) =>
      !q ||
      [`/${skill.command}`, skill.name, skill.description].some((value) =>
        value?.toLowerCase().includes(q),
      ),
  );
  const dirty = detail !== null && draft !== splitFrontmatter(detail.content).body;
  const subagentKinds = new Map<string, string>(Object.entries(C.agent.subagentKinds));

  return (
    <div className="zz-warehouse-grid" data-testid="warehouse-skills">
      <aside className="zz-warehouse-side">
        <Segmented<Mode>
          size="sm"
          label={C.warehouse.tabSkills}
          testId="skills-mode"
          value={mode}
          options={[
            { value: "fanqie", label: C.warehouse.modeFanqie },
            { value: "toutiao", label: C.warehouse.modeToutiao },
          ]}
          onChange={(next) => {
            setQuery("");
            setMode(next);
            setActiveId("");
          }}
        />

        <section className="zz-panel-box">
          <input
            type="search"
            className="zz-input"
            data-testid="skill-search"
            aria-label={C.warehouse.searchSkills}
            placeholder={C.warehouse.searchSkills}
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
          />
          {!skills ? (
            <Skeleton lines={5} />
          ) : matching?.length ? (
            <ul className="zz-source-list">
              {matching.map((skill) => {
                const enabled = skill.enabled !== false;
                return (
                  <li key={skill.id}>
                    <button
                      type="button"
                      className="zz-source-row"
                      data-testid={`skill-row-${skill.id}`}
                      aria-current={skill.id === activeId ? "true" : undefined}
                      data-active={skill.id === activeId}
                      data-disabled={!enabled ? "true" : undefined}
                      onClick={() => setActiveId(skill.id)}
                    >
                      <span>
                        <strong>/{skill.command}</strong>
                        <span className="zz-muted">{skill.name}</span>
                      </span>
                      <span className="zz-row">
                        {!enabled ? (
                          <span className="zz-meta-tag">{C.warehouse.disabledBadge}</span>
                        ) : null}
                        <span className="zz-meta-tag">{C.warehouse.sourceBadge(skill.source)}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="zz-muted">
              {skills.length ? C.warehouse.noSkillsFound : C.warehouse.emptySkills}
            </p>
          )}
        </section>

        <SkillImportControls
          mode={mode}
          readonly={readonly}
          onImported={async (skillId) => {
            setQuery("");
            setActiveId(skillId);
            await loadList();
          }}
        />

        {diagnostics.length > 0 ? (
          <details className="zz-panel-box">
            <summary className="zz-row">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>{C.warehouse.diagnosticsTitle(diagnostics.length)}</span>
            </summary>
            <ul className="zz-source-list">
              {diagnostics.map((d, idx) => (
                <li key={`${d.source}-${d.dir}-${idx}`} className="zz-muted">
                  <strong>{d.dir}</strong>: {d.reason}
                </li>
              ))}
            </ul>
          </details>
        ) : null}

        {styles.length > 0 ? (
          <section className="zz-panel-box">
            <h3>{C.warehouse.stylePacksTitle}</h3>
            <ul className="zz-source-list">
              {styles.map((pack) => (
                <li key={pack.id} className="zz-style-item">
                  <strong>{pack.name}</strong>
                  <span className="zz-meta-tag">{pack.id}</span>
                  <p className="zz-muted">{pack.description}</p>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </aside>

      <div className="zz-warehouse-main">
        {detail ? (
          <div className="zz-stack">
            <header className="zz-warehouse-bar">
              <div>
                <h2>
                  /{detail.skill.command} · {detail.skill.name}
                </h2>
                <p className="zz-muted">{detail.skill.description}</p>
                <div className="zz-row">
                  <span className="zz-meta-tag">
                    {C.warehouse.sourceBadge(detail.skill.source)}
                  </span>
                  <span className="zz-meta-tag">
                    {detail.skill.compat === "adapted"
                      ? C.warehouse.compatAdapted
                      : C.warehouse.compatNative}
                  </span>
                </div>
              </div>
              <div className="zz-row">
                <Button
                  size="sm"
                  variant={detail.skill.enabled !== false ? "soft" : "primary"}
                  data-testid="skill-toggle-enabled"
                  loading={busy === "toggle"}
                  onClick={() => void toggleSkillEnabled(detail.skill)}
                >
                  <Power size={13} aria-hidden="true" />
                  {detail.skill.enabled !== false
                    ? C.warehouse.toggleDisable
                    : C.warehouse.toggleEnable}
                </Button>
                {isBuiltin ? (
                  <>
                    <input
                      type="text"
                      className="zz-input"
                      data-testid="skill-fork-id"
                      value={forkId}
                      disabled={readonly || busy !== ""}
                      placeholder={C.warehouse.forkTargetPlaceholder}
                      onChange={(e) => setForkId(e.target.value)}
                    />
                    <Button
                      size="sm"
                      variant="primary"
                      data-testid="skill-fork-submit"
                      loading={busy === "fork"}
                      disabled={readonly || !forkId.trim()}
                      onClick={() => void forkSkill()}
                    >
                      <Copy size={13} aria-hidden="true" />
                      {C.warehouse.forkSubmit}
                    </Button>
                  </>
                ) : isUserSkill ? (
                  <>
                    <Button
                      size="sm"
                      variant="primary"
                      data-testid="skill-save-btn"
                      loading={busy === "save"}
                      disabled={readonly || !dirty}
                      onClick={() => void saveSkill()}
                    >
                      <Save size={13} aria-hidden="true" />
                      {C.warehouse.saveSkill}
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      data-testid="skill-revert-btn"
                      disabled={readonly || dirty || Boolean(busy)}
                      onClick={() => void saveSkill(true)}
                    >
                      恢复上一版
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      data-testid="skill-delete-btn"
                      loading={busy === "delete"}
                      disabled={readonly}
                      onClick={() => void removeSkill()}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                      {C.warehouse.deleteSkill}
                    </Button>
                  </>
                ) : null}
              </div>
            </header>

            <section className="zz-panel-box zz-skill-meta" data-testid="skill-meta-card">
              <dl className="zz-skill-meta__grid">
                <div>
                  <dt>{C.warehouse.skillMetaCommand}</dt>
                  <dd>/{detail.skill.command}</dd>
                </div>
                <div>
                  <dt>{C.warehouse.skillMetaSubagent}</dt>
                  <dd>
                    {detail.skill.defaultSubagent
                      ? (subagentKinds.get(detail.skill.defaultSubagent) ??
                        detail.skill.defaultSubagent)
                      : C.warehouse.skillMetaNone}
                  </dd>
                </div>
                <div>
                  <dt>{C.warehouse.skillMetaStyleOverlay}</dt>
                  <dd>
                    {detail.skill.styleOverlay ? C.warehouse.skillMetaOn : C.warehouse.skillMetaOff}
                  </dd>
                </div>
                <div>
                  <dt>{C.warehouse.skillMetaRefs}</dt>
                  <dd>{C.warehouse.skillMetaRefsCount(detail.skill.references.length)}</dd>
                </div>
                {detail.skill.when ? (
                  <div className="zz-skill-meta__wide">
                    <dt>{C.warehouse.skillMetaWhen}</dt>
                    <dd>{detail.skill.when}</dd>
                  </div>
                ) : null}
                {detail.skill.allowedTools?.length ? (
                  <div className="zz-skill-meta__wide">
                    <dt>{C.warehouse.skillMetaTools}</dt>
                    <dd>
                      {detail.skill.allowedTools.map((t) => C.agent.tools[t] ?? t).join(" · ")}
                    </dd>
                  </div>
                ) : null}
              </dl>
            </section>

            <label className="zz-stack">
              <strong>{C.warehouse.skillBodyTitle}</strong>
              <textarea
                className="zz-textarea zz-skill-editor"
                data-testid="skill-content-editor"
                rows={18}
                value={draft}
                readOnly={!isUserSkill || readonly}
                onChange={(e) => setDraft(e.target.value)}
              />
            </label>

            {Object.keys(detail.references).length > 0 ? (
              <section className="zz-panel-box">
                <h3>{C.warehouse.referencesTitle}</h3>
                <div className="zz-stack">
                  {Object.entries(detail.references).map(([refName, refBody]) => (
                    <details key={refName} className="zz-report-box">
                      <summary>{refName}</summary>
                      <pre className="zz-report-pre">{refBody}</pre>
                    </details>
                  ))}
                </div>
              </section>
            ) : null}
          </div>
        ) : (
          <Empty icon={<Sparkles size={20} aria-hidden="true" />} title={C.warehouse.emptySkills} />
        )}
      </div>
    </div>
  );
}
