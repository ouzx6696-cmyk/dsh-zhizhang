import React, { useState } from "react";
import { FLAVOR_LABELS, type WritingProfile } from "@zhizhang/fanqie/schemas";
import { TextField } from "./TextField";

type Flavor = NonNullable<WritingProfile["flavor"]>;
type Dimension = keyof typeof FLAVOR_LABELS;
const DIMENSIONS: readonly Dimension[] = [
  "gaze",
  "warmth",
  "camera",
  "dialogue",
  "exceptions",
  "anchor",
];
const prompts: Record<Dimension, string> = {
  gaze: "叙述者先留意什么？哪些判断交给读者？",
  warmth: "人物如何表达亲近、体面或疏离？",
  camera: "跟谁看？什么时候可以切换视角？",
  dialogue: "怎样称呼、打断或回避对方？",
  exceptions: "什么会破坏本书语感？哪些场合允许例外？",
  anchor: "缺少已核对样段时，用什么场景或口吻起笔？",
};

function Terms({
  label,
  id,
  items,
  disabled,
  onChange,
}: {
  label: string;
  id: string;
  items?: string[];
  disabled: boolean;
  onChange: (items: string[]) => void;
}) {
  const [draft, setDraft] = useState<string>();
  return (
    <TextField
      label={label}
      testId={`writing-${id}`}
      disabled={disabled}
      placeholder="用顿号或逗号分隔"
      value={draft ?? items?.join("、") ?? ""}
      onChange={(text) => {
        setDraft(text);
        onChange([
          ...new Set(
            text
              .split(/[、,，]/)
              .map((s) => s.trim())
              .filter(Boolean),
          ),
        ]);
      }}
      onBlur={() => setDraft(undefined)}
    />
  );
}

export function WritingProfileFlavor({
  value,
  onChange,
  disabled,
}: {
  value: WritingProfile;
  onChange: (value: WritingProfile) => void;
  disabled: boolean;
}) {
  const flavor = value.flavor ?? {};
  const change = (patch: Flavor) => onChange({ ...value, flavor: { ...flavor, ...patch } });
  const range = value.chapterLength;
  return (
    <div data-testid="writing-flavor">
      <strong>创作参数与风味契约</strong>
      <div className="zz-stack">
        <TextField
          label="载体"
          testId="writing-carrier"
          disabled={disabled}
          value={value.carrier ?? ""}
          placeholder="例如手机连载、纸书"
          onChange={(carrier) => onChange({ ...value, carrier: carrier.slice(0, 120) })}
        />
        <TextField
          label="语域"
          testId="writing-register"
          disabled={disabled}
          value={value.register ?? ""}
          placeholder="例如市井白话、官场书面语"
          onChange={(register) => onChange({ ...value, register: register.slice(0, 120) })}
        />
        <p className="zz-muted">目标章长可设为 500 至 20000 字。两项留空时沿用原有单章目标。</p>
        {(["min", "max"] as const).map((key) => (
          <TextField
            key={key}
            type="number"
            label={key === "min" ? "章长下限" : "章长上限"}
            testId={`writing-length-${key}`}
            disabled={disabled}
            value={String(range?.[key] || "")}
            onChange={(text) => {
              const next = { min: 0, max: 0, ...range, [key]: Number(text) };
              onChange({ ...value, chapterLength: next.min || next.max ? next : null });
            }}
          />
        ))}
        {range &&
          (!Number.isInteger(range.min) ||
            !Number.isInteger(range.max) ||
            range.min < 500 ||
            range.max > 20000 ||
            range.min > range.max) && (
            <p role="alert">请同时填写整数上下限，下限不能高于上限，且须在允许范围内。</p>
          )}
        {DIMENSIONS.map((key) => (
          <TextField
            key={key}
            label={FLAVOR_LABELS[key]}
            testId={`writing-flavor-${key}`}
            disabled={disabled}
            multiline
            value={flavor[key] ?? ""}
            placeholder={prompts[key]}
            onChange={(text) => change({ [key]: text.slice(0, 600) })}
          />
        ))}
        <Terms
          label="硬穿帮词"
          id="hardBans"
          disabled={disabled}
          items={flavor.hardBans}
          onChange={(hardBans) => change({ hardBans })}
        />
        <Terms
          label="待复核词"
          id="reviewTerms"
          disabled={disabled}
          items={flavor.reviewTerms}
          onChange={(reviewTerms) => change({ reviewTerms })}
        />
        <Terms
          label="豁免词"
          id="exemptions"
          disabled={disabled}
          items={flavor.exemptions}
          onChange={(exemptions) => change({ exemptions })}
        />
        <Terms
          label="人名豁免"
          id="nameExemptions"
          disabled={disabled}
          items={value.nameExemptions}
          onChange={(nameExemptions) => onChange({ ...value, nameExemptions })}
        />
        <label>
          <input
            type="checkbox"
            data-testid="writing-flavor-strict"
            disabled={disabled}
            checked={flavor.strict ?? false}
            onChange={(event) => change({ strict: event.target.checked })}
          />
          严格检查破味词
        </label>
      </div>
    </div>
  );
}
