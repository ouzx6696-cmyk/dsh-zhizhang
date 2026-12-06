import { COMMON_COPY } from "../copy/common.js";
import {
  cx,
  progressStepState,
  toneClass,
  type BadgeProps,
  type BrandProps,
  type KbdProps,
  type StepsProps,
} from "./types.js";

export function Brand({
  label = COMMON_COPY["app.name"],
  className,
  children = COMMON_COPY["app.mark"],
}: BrandProps) {
  return (
    <span className={cx("zz-brand", className)} aria-label={label}>
      {children}
    </span>
  );
}

export function Steps({ steps, current, label, className }: StepsProps) {
  return (
    <ol className={cx("zz-steps", className)} aria-label={label}>
      {steps.map((step, index) => {
        const state = progressStepState(index, current);
        const itemLabel = typeof step === "string" ? step : step.label;
        const key = typeof step === "string" ? `${index}-${step}` : step.id;
        return (
          <li key={key} data-state={state} aria-current={state === "current" ? "step" : undefined}>
            <span>{state === "done" ? "✓" : index + 1}</span>
            {itemLabel}
          </li>
        );
      })}
    </ol>
  );
}

export function Kbd({ className, children }: KbdProps) {
  return <kbd className={cx("zz-kbd", className)}>{children}</kbd>;
}

export function Badge({
  tone = "neutral",
  variant = "soft",
  size = "sm",
  className,
  children,
}: BadgeProps) {
  return (
    <span
      className={cx(
        "zz-badge",
        `zz-badge--${variant}`,
        `zz-badge--${size}`,
        toneClass(tone),
        className,
      )}
    >
      {variant === "dot" ? <span className="zz-badge__dot" aria-hidden="true" /> : null}
      <span>{children}</span>
    </span>
  );
}
