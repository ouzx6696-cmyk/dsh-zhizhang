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

/** 织章专属几何 SVG 标志：经纬织页 × 笔锋印章（24×24 精密网格，小尺寸锐利通透）。 */
function BrandMark() {
  return (
    <svg
      className="zz-brand__svg"
      viewBox="0 0 24 24"
      width="17"
      height="17"
      fill="none"
      aria-hidden="true"
    >
      {/* 外经纬书页菱框：左页与右页交织 */}
      <path
        d="M12 3.2L4.2 7.6v8.8L12 20.8l7.8-4.4V7.6L12 3.2Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
        opacity="0.45"
      />
      {/* 经纬交织双丝带（象征「织」与「章」的书脊展开） */}
      <path
        d="M5.5 8.8L12 12.6l6.5-3.8"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M5.5 14.2L12 18l6.5-3.8"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity="0.82"
      />
      {/* 中轴笔锋与墨眼 */}
      <path d="M12 4.5v13.5" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
      <circle cx="12" cy="8.4" r="1.55" fill="currentColor" />
    </svg>
  );
}

export function Brand({ label = COMMON_COPY["app.name"], className, children }: BrandProps) {
  return (
    <span
      className={cx("zz-brand", className)}
      role={label ? "img" : undefined}
      aria-label={label || undefined}
      aria-hidden={label ? undefined : true}
    >
      {children ?? <BrandMark />}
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
