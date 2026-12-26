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

function asRole(value: string): Entity["role"] | undefined {
  return value === "core" || value === "regular" || value === "exited" ? value : undefined;
}

function asBasis(value: string): Entity["basis"] | undefined {
  return value === "witnessed" || value === "reported" || value === "inferred" ? value : undefined;
}

function asConfirmation(value: string): Entity["confirmation"] | undefined {
  return value === "pending" || value === "confirmed" || value === "invalidated"
    ? value
    : undefined;
}

function positiveInt(raw: string): number | undefined {
  if (!/^\d+$/.test(raw.trim())) return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 1 ? value : undefined;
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
  const [role, setRole] = useState(initial?.role ?? "");
  const [hiddenCard, setHiddenCard] = useState(initial?.hiddenCard ?? "");
  const [revealAtInput, setRevealAtInput] = useState(
    initial?.revealAt !== undefined ? String(initial.revealAt) : "",
  );
  const [validFromInput, setValidFromInput] = useState(
    initial?.validFrom !== undefined ? String(initial.validFrom) : "",
  );
  const [validUntilInput, setValidUntilInput] = useState(
    initial?.validUntil !== undefined ? String(initial.validUntil) : "",
  );
  const [basis, setBasis] = useState(initial?.basis ?? "");
  const [confirmation, setConfirmation] = useState(initial?.confirmation ?? "");
  const revealAt = positiveInt(revealAtInput);
  const validFrom = positiveInt(validFromInput);
  const validUntil = positiveInt(validUntilInput);
  const invalidNumber =
    (revealAtInput.trim() !== "" && revealAt === undefined) ||
    (validFromInput.trim() !== "" && validFrom === undefined) ||
    (validUntilInput.trim() !== "" && validUntil === undefined) ||
    (validFrom !== undefined && validUntil !== undefined && validUntil < validFrom);

  const submit = () => {
    if (!name.trim() || invalidNumber) return;
    const roleValue = asRole(role);
    const basisValue = asBasis(basis);
    const confirmationValue = asConfirmation(confirmation);
    const relatedValue = splitTokens(related);
    const next: Entity = {
      id: initial?.id ?? `ent-${Date.now().toString(36)}`,
      kind,
      name: name.trim(),
      aliases: splitTokens(aliases),
      summary: summary.trim(),
      ...(voiceAnchor.trim() ? { voiceAnchor: voiceAnchor.trim() } : {}),
      locked: initial?.locked ?? [],
      ...(initial?.matchCase !== undefined ? { matchCase: initial.matchCase } : {}),
      ...(roleValue ? { role: roleValue } : {}),
      ...(hiddenCard.trim() ? { hiddenCard: hiddenCard.trim() } : {}),
      ...(revealAt !== undefined ? { revealAt } : {}),
      ...(basisValue ? { basis: basisValue } : {}),
      ...(validFrom !== undefined ? { validFrom } : {}),
      ...(validUntil !== undefined ? { validUntil } : {}),
      ...(confirmationValue ? { confirmation: confirmationValue } : {}),
      ...(initial?.sourceRevision ? { sourceRevision: initial.sourceRevision } : {}),
      ...(isGlobal ? { global: true } : {}),
      ...(relatedValue.length ? { related: relatedValue } : {}),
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
            disabled={!name.trim() || invalidNumber}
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

        <div className="zz-outline-form__row">
          <label className="zz-brief-field">
            <span>人物角色</span>
            <select
              className="zz-input"
              data-testid="entity-form-role"
              value={role}
              onChange={(e) => setRole(e.target.value)}
            >
              <option value="">未设</option>
              <option value="core">核心人物</option>
              <option value="regular">常驻小人物</option>
              <option value="exited">已退场</option>
            </select>
          </label>
          <label className="zz-brief-field">
            <span>底牌揭晓章</span>
            <input
              type="number"
              min={1}
              className="zz-input"
              data-testid="entity-form-reveal-at"
              value={revealAtInput}
              onChange={(e) => setRevealAtInput(e.target.value)}
            />
          </label>
        </div>

        <label className="zz-brief-field">
          <span>未揭底牌</span>
          <textarea
            className="zz-textarea"
            rows={2}
            data-testid="entity-form-hidden-card"
            value={hiddenCard}
            onChange={(e) => setHiddenCard(e.target.value)}
          />
        </label>

        <div className="zz-outline-form__row">
          <label className="zz-brief-field">
            <span>事实有效期起</span>
            <input
              type="number"
              min={1}
              className="zz-input"
              data-testid="entity-form-valid-from"
              value={validFromInput}
              onChange={(e) => setValidFromInput(e.target.value)}
            />
          </label>
          <label className="zz-brief-field">
            <span>事实有效期止</span>
            <input
              type="number"
              min={1}
              className="zz-input"
              data-testid="entity-form-valid-until"
              value={validUntilInput}
              onChange={(e) => setValidUntilInput(e.target.value)}
            />
          </label>
        </div>

        <div className="zz-outline-form__row">
          <label className="zz-brief-field">
            <span>依据来源</span>
            <select
              className="zz-input"
              data-testid="entity-form-basis"
              value={basis}
              onChange={(e) => setBasis(e.target.value)}
            >
              <option value="">未设</option>
              <option value="witnessed">亲历</option>
              <option value="reported">转述</option>
              <option value="inferred">推断</option>
            </select>
          </label>
          <label className="zz-brief-field">
            <span>确认状态</span>
            <select
              className="zz-input"
              data-testid="entity-form-confirmation"
              value={confirmation}
              onChange={(e) => setConfirmation(e.target.value)}
            >
              <option value="">未设</option>
              <option value="pending">待确认</option>
              <option value="confirmed">已确认</option>
              <option value="invalidated">已失效</option>
            </select>
          </label>
        </div>

        <label className="zz-brief-field">
          <span>{C.bibleCenter.fieldRelated}</span>
          <input
            type="text"
            className="zz-input"
            value={related}
            onChange={(e) => setRelated(e.target.value)}
          />
        </label>

        <label className="zz-check-row">
          <span>{C.bibleCenter.fieldGlobal}</span>
          <input
            type="checkbox"
            checked={isGlobal}
            onChange={(e) => setIsGlobal(e.target.checked)}
          />
        </label>
        {invalidNumber ? (
          <p role="alert">揭晓章或有效期须为正整数，且有效期结束不得早于开始。</p>
        ) : null}
      </div>
    </Dialog>
  );
}
