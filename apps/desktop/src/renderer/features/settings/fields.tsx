import React, { useEffect, useState } from "react";
import { TextField } from "../workspace/TextField";

/** 数字输入：编辑中允许临时清空或改写，提交与失焦时回落到合法数字。 */
export function NumberField({
  label,
  value,
  onChange,
  testId,
  hint,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  testId: string;
  hint?: string;
}) {
  const [raw, setRaw] = useState(String(value));
  useEffect(() => setRaw(String(value)), [value]);
  return (
    <TextField
      label={label}
      type="number"
      value={raw}
      testId={testId}
      hint={hint}
      onChange={(nextRaw) => {
        setRaw(nextRaw);
        const next = Number(nextRaw);
        if (nextRaw.trim() !== "" && Number.isFinite(next)) onChange(next);
      }}
      onBlur={() => setRaw(String(value))}
    />
  );
}

export function Section({
  title,
  children,
  testId,
}: {
  title: string;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <section className="zz-settings__section" data-testid={testId}>
      <h3>{title}</h3>
      {children}
    </section>
  );
}
