import React from "react";
import {
  BOOK_PACES,
  PACE_LABELS,
  STORY_TYPES,
  VOICES,
  type WritingProfile,
} from "@zhizhang/fanqie/schemas";
import { DESKTOP_COPY } from "@zhizhang/ui/copy";
import { Button, Select } from "@zhizhang/ui/primitives";
import { TextField } from "./TextField";
import { WritingProfileFlavor } from "./WritingProfileFlavor";
import { writingProfileValidationErrors } from "./writing-profile-validation";

const C = DESKTOP_COPY.outlineBoard.writing;
export function WritingProfileFields({
  value,
  onChange,
  open,
  disabled = false,
}: {
  value: WritingProfile;
  onChange: (next: WritingProfile) => void;
  open?: boolean;
  disabled?: boolean;
}) {
  const field = <T extends string>(
    name: string,
    label: string,
    current: T | undefined,
    items: readonly T[],
    change: (next: T | "") => void,
    caption: (key: T) => string = (key) => key,
  ) => (
    <div className="zz-field">
      <span className="zz-field__label">{label}</span>
      <Select<T | "">
        label={label}
        testId={`writing-${name}`}
        value={current ?? ""}
        disabled={disabled}
        options={[
          { value: "", label: C.inherit },
          ...items.map((key) => ({ value: key, label: caption(key) })),
        ]}
        onChange={change}
      />
    </div>
  );
  const errors = writingProfileValidationErrors(value);
  return (
    <>
      <details data-testid="writing-profile" open={open}>
        <summary>
          {C.title} ·{" "}
          {[value.story, value.voice, value.pace && PACE_LABELS[value.pace]]
            .filter(Boolean)
            .join(" / ") ||
            (value.agreement ||
            value.flavor ||
            value.carrier ||
            value.register ||
            value.chapterLength ||
            value.nameExemptions?.length
              ? C.custom
              : C.inherit)}
        </summary>
        <div className="zz-stack">
          <p className="zz-muted">{C.hint}</p>
          {field("story", C.story, value.story, STORY_TYPES, (story) =>
            onChange({ ...value, story }),
          )}
          {field("voice", C.voice, value.voice, VOICES, (voice) => onChange({ ...value, voice }))}
          {field(
            "pace",
            C.pace,
            value.pace || undefined,
            BOOK_PACES,
            (pace) => onChange({ ...value, pace }),
            (key) => PACE_LABELS[key],
          )}
          <TextField
            label={C.agreement}
            testId="writing-agreement"
            multiline
            disabled={disabled}
            value={value.agreement ?? ""}
            placeholder={C.example}
            onChange={(agreement) => onChange({ ...value, agreement: agreement.slice(0, 600) })}
          />
          <WritingProfileFlavor value={value} onChange={onChange} disabled={disabled} />
          <Button
            type="button"
            size="sm"
            disabled={disabled}
            data-testid="writing-fast"
            onClick={() => onChange({ ...value, voice: "松弛白话", pace: "fast" })}
          >
            {C.fast}
          </Button>
        </div>
      </details>
      {errors.length > 0 ? (
        <div className="zz-panel-box" role="alert" data-testid="writing-profile-errors">
          <strong>写法还有未修正项</strong>
          <ul>
            {errors.map((error, index) => (
              <li key={`${error}-${index}`}>{error}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </>
  );
}
