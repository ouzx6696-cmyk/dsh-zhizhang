import React, { useState } from "react";
import { COPY, DESKTOP_COPY } from "@zhizhang/ui/copy";
import { Button, Dialog } from "@zhizhang/ui/primitives";
import type { Entity } from "@zhizhang/fanqie/bible";

const C = DESKTOP_COPY;
const ENTITY_KINDS: readonly Entity["kind"][] = [
  "character",
  "place",
  "faction",
  "item",
  "rule",
  "term",
];

function isEntityKind(value: string): value is Entity["kind"] {
  return ENTITY_KINDS.some((k) => k === value);
}

function splitTokens(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[,，/、]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}

export function BibleEntityDialog({
  initial,
  busy,
  onClose,
  onSave,
}: {
  initial: Entity | null;
  busy: boolean;
  onClose: () => void;
  onSave: (entity: Entity) => Promise<void>;
}) {
  const isNew = !initial;
  const [name, setName] = useState(initial?.name ?? "");
  const [kind, setKind] = useState<Entity["kind"]>(initial?.kind ?? "character");
  const [aliases, setAliases] = useState((initial?.aliases ?? []).join(" / "));
  const [summary, setSummary] = useState(initial?.summary ?? "");
  const [voiceAnchor, setVoiceAnchor] = useState(initial?.voiceAnchor ?? "");
  const [related, setRelated] = useState((initial?.related ?? []).join(", "));
  const [isGlobal, setIsGlobal] = useState(Boolean(initial?.global));

  const submit = () => {
    if (!name.trim()) return;
    const next: Entity = {
      id: initial?.id ?? `ent-${Date.now().toString(36)}`,
      kind,
      name: name.trim(),
      aliases: splitTokens(aliases),
      summary: summary.trim(),
      ...(voiceAnchor.trim() ? { voiceAnchor: voiceAnchor.trim() } : {}),
      locked: initial?.locked ?? [],
      ...(isGlobal ? { global: true } : {}),
      ...(splitTokens(related).length ? { related: splitTokens(related) } : {}),
      provenance: { source: "author", at: new Date().toISOString() },
    };
    void onSave(next);
  };

  return (
    <Dialog
      title={isNew ? C.bibleCenter.addEntity : C.bibleCenter.editEntity}
      closeLabel={COPY.close}
      size="md"
      testId="bible-entity-dialog"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{COPY.cancel}</Button>
          <Button
            variant="primary"
            data-testid="bible-entity-save"
            loading={busy}
            disabled={!name.trim()}
            onClick={submit}
          >
            {C.bibleCenter.saveEntity}
          </Button>
        </>
      }
    >
      <div className="zz-outline-form">
        <div className="zz-outline-form__row">
          <label className="zz-brief-field">
            <span>{C.bibleCenter.fieldName}</span>
            <input
              type="text"
              className="zz-input"
              data-testid="entity-form-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
          </label>
          <label className="zz-brief-field">
            <span>{C.bibleCenter.fieldKind}</span>
            <select
              className="zz-input"
              data-testid="entity-form-kind"
              value={kind}
              onChange={(e) => {
                if (isEntityKind(e.target.value)) setKind(e.target.value);
              }}
            >
              {ENTITY_KINDS.map((item) => (
                <option key={item} value={item}>
                  {C.bibleCenter.entityKindLabel(item)}
                </option>
              ))}
            </select>
          </label>
        </div>

        <label className="zz-brief-field">
          <span>{C.bibleCenter.fieldAliases}</span>
          <input
            type="text"
            className="zz-input"
            data-testid="entity-form-aliases"
            value={aliases}
            onChange={(e) => setAliases(e.target.value)}
          />
        </label>

        <label className="zz-brief-field">
          <span>{C.bibleCenter.fieldSummary}</span>
          <textarea
            className="zz-textarea"
            rows={3}
            data-testid="entity-form-summary"
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
          />
        </label>

        <label className="zz-brief-field">
          <span>{C.bibleCenter.fieldVoiceAnchor}</span>
          <input
            type="text"
            className="zz-input"
            data-testid="entity-form-voice"
            placeholder={C.bibleCenter.fieldVoicePlaceholder}
            value={voiceAnchor}
            onChange={(e) => setVoiceAnchor(e.target.value)}
          />
        </label>

        <label className="zz-brief-field">
          <span>{C.bibleCenter.fieldRelated}</span>
          <input
            type="text"
            className="zz-input"
            value={related}
            onChange={(e) => setRelated(e.target.value)}
          />
        </label>

        <label className="zz-workflow__opt">
          <span>{C.bibleCenter.fieldGlobal}</span>
          <input
            type="checkbox"
            checked={isGlobal}
            onChange={(e) => setIsGlobal(e.target.checked)}
          />
        </label>
      </div>
    </Dialog>
  );
}
