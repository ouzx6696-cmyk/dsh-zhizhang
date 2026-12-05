import { COMMON_COPY } from "../copy/common.js";
import { cx, progressStepState, type BrandProps, type StepsProps } from "./types.js";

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
