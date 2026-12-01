import React, { useMemo, useState } from "react";
import { Edit3, Lock, Plus, Search, X } from "lucide-react";
import { DESKTOP_COPY } from "@zhizhang/ui/copy";
import { Button, Empty } from "@zhizhang/ui/primitives";
import type { Entity, StateEntry } from "@zhizhang/fanqie/bible";

const C = DESKTOP_COPY;
type EntityFilter = "all" | "locked" | "global";

export function BibleEntitiesTab({
  entities,
  states,
  readonly,
  busy,
  onUpdateLocks,
  onCreateEntity,
  onEditEntity,
}: {
  entities: readonly Entity[];
  states: readonly StateEntry[];
  readonly: boolean;
  busy: string;
  onUpdateLocks: (entityId: string, locked: string[]) => Promise<void>;
  onCreateEntity: () => void;
  onEditEntity: (entity: Entity) => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<EntityFilter>("all");
  const [draftLock, setDraftLock] = useState<Record<string, string>>({});

  const filteredEntities = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entities.filter((entity) => {
      if (filter === "locked" && entity.locked.length === 0) return false;
      if (filter === "global" && !entity.global && entity.kind !== "rule") return false;
      if (!q) return true;
      return (
        entity.name.toLowerCase().includes(q) ||
        entity.summary.toLowerCase().includes(q) ||
        entity.aliases.some((a) => a.toLowerCase().includes(q)) ||
        entity.locked.some((l) => l.toLowerCase().includes(q))
      );
    });
  }, [entities, query, filter]);

  const addLock = async (entity: Entity) => {
    const rule = (draftLock[entity.id] ?? "").trim();
    if (!rule) return;
    await onUpdateLocks(entity.id, [...entity.locked, rule]);
    setDraftLock((prev) => ({ ...prev, [entity.id]: "" }));
  };

  const removeLock = async (entity: Entity, rule: string) => {
    await onUpdateLocks(
      entity.id,
      entity.locked.filter((item) => item !== rule),
    );
  };

  const entityNameById = new Map(entities.map((item) => [item.id, item.name]));

  return (
    <div className="zz-bible-center__body">
      <div className="zz-bible-toolbar">
        <div className="zz-hub__search">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            value={query}
            placeholder={C.bibleCenter.searchPlaceholder}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="zz-seg" role="group" aria-label={C.bibleCenter.tabEntities}>
          <button
            type="button"
            className="zz-seg__btn"
            aria-pressed={filter === "all"}
            data-testid="entity-filter-all"
            onClick={() => setFilter("all")}
          >
            {C.memoryCenter.filterAll}
          </button>
          <button
            type="button"
            className="zz-seg__btn"
            aria-pressed={filter === "locked"}
            data-testid="entity-filter-locked"
            onClick={() => setFilter("locked")}
          >
            {C.memoryCenter.filterLocked}
          </button>
          <button
            type="button"
            className="zz-seg__btn"
            aria-pressed={filter === "global"}
            data-testid="entity-filter-global"
            onClick={() => setFilter("global")}
          >
            {C.memoryCenter.filterGlobal}
          </button>
        </div>
        {!readonly ? (
          <Button size="sm" variant="soft" data-testid="bible-add-entity" onClick={onCreateEntity}>
            <Plus size={13} aria-hidden="true" />
            {C.bibleCenter.addEntity}
          </Button>
        ) : null}
      </div>

      {filteredEntities.length ? (
        <div className="zz-card-grid">
          {filteredEntities.map((entity) => {
            const entityStates = states.filter(
              (s) => s.entity === entity.id || s.entity === entity.name,
            );
            const lockSaving = busy === `lock-${entity.id}`;
            return (
              <article
                key={entity.id}
                className="zz-entity-card"
                data-testid={`entity-card-${entity.id}`}
              >
                <header className="zz-entity-card__head">
                  <strong>{entity.name}</strong>
                  <div className="zz-row">
                    {entity.global ? (
                      <span className="zz-meta-tag zz-meta-tag--accent">
                        {C.memoryCenter.globalBadge}
                      </span>
                    ) : null}
                    <span className="zz-meta-tag">
                      {C.bibleCenter.entityKindLabel(entity.kind)}
                    </span>
                    {!readonly ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        data-testid={`entity-edit-${entity.id}`}
                        onClick={() => onEditEntity(entity)}
                      >
                        <Edit3 size={12} aria-hidden="true" />
                      </Button>
                    ) : null}
                  </div>
                </header>
                {entity.aliases.length ? (
                  <p className="zz-muted">{entity.aliases.join(" / ")}</p>
                ) : null}
                <p>{entity.summary}</p>
                {entity.voiceAnchor ? (
                  <p className="zz-voice-anchor">
                    <em>{C.bibleCenter.voiceBadge}</em>
                    {entity.voiceAnchor}
                  </p>
                ) : null}
                {entity.related && entity.related.length > 0 ? (
                  <p className="zz-muted">
                    <em>{C.memoryCenter.relatedTitle}</em>{" "}
                    {entity.related.map((id) => entityNameById.get(id) ?? id).join(" · ")}
                  </p>
                ) : null}

                <div className="zz-lock-box">
                  <div className="zz-lock-box__head">
                    <Lock size={12} aria-hidden="true" />
                    <span>{C.memoryCenter.locksTitle}</span>
                  </div>
                  {entity.locked.length ? (
                    <ul className="zz-lock-list">
                      {entity.locked.map((rule) => (
                        <li key={rule} data-testid="entity-lock-rule">
                          <span>{rule}</span>
                          {!readonly ? (
                            <button
                              type="button"
                              className="zz-lock-list__rm"
                              aria-label={C.memoryCenter.lockRemove}
                              disabled={lockSaving}
                              onClick={() => void removeLock(entity, rule)}
                            >
                              <X size={12} />
                            </button>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="zz-muted">{C.memoryCenter.locksEmpty}</p>
                  )}
                  {!readonly ? (
                    <div className="zz-lock-add">
                      <input
                        type="text"
                        value={draftLock[entity.id] ?? ""}
                        placeholder={C.memoryCenter.lockPlaceholder}
                        data-testid={`entity-lock-input-${entity.id}`}
                        onChange={(e) =>
                          setDraftLock((prev) => ({ ...prev, [entity.id]: e.target.value }))
                        }
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void addLock(entity);
                          }
                        }}
                      />
                      <Button
                        size="sm"
                        loading={lockSaving}
                        disabled={!(draftLock[entity.id] ?? "").trim()}
                        data-testid={`entity-lock-add-${entity.id}`}
                        onClick={() => void addLock(entity)}
                      >
                        <Plus size={12} aria-hidden="true" />
                        {C.memoryCenter.lockAdd}
                      </Button>
                    </div>
                  ) : null}
                </div>

                {entityStates.length ? (
                  <ul className="zz-state-list">
                    {entityStates.slice(0, 5).map((st) => (
                      <li key={st.id}>
                        <span>{st.field}</span>
                        <strong>
                          {st.value}
                          <em className="zz-state-status" data-status={st.status}>
                            {st.status === "confirmed"
                              ? C.memoryCenter.stateConfirmed
                              : C.memoryCenter.statePlanned}
                          </em>
                        </strong>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </article>
            );
          })}
        </div>
      ) : (
        <Empty title={C.bibleCenter.emptyEntities} />
      )}
    </div>
  );
}
