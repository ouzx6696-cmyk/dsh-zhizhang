import { useEffect, useId, useRef } from "react";
import { COMMON_COPY } from "../copy/common.js";
import {
  cx,
  dialogClasses,
  emptyClasses,
  noticeClasses,
  skeletonClasses,
  spinnerClasses,
  statusChipClasses,
  tagClasses,
  type DialogProps,
  type EmptyProps,
  type NoticeProps,
  type SkeletonProps,
  type SpinnerProps,
  type StatusChipProps,
  type TagProps,
} from "./types.js";

export function Dialog({
  open = true,
  title,
  description,
  size = "md",
  closeLabel,
  footer,
  className,
  testId,
  onClose,
  children,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const pointerDownOnBackdrop = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open) {
      if (!el.open) {
        if (typeof el.showModal === "function") {
          el.showModal();
        } else {
          el.setAttribute("open", "");
        }
      }
    } else if (el.open) {
      if (typeof el.close === "function") {
        el.close();
      } else {
        el.removeAttribute("open");
      }
    }
  }, [open]);

  const titleId = useId();
  return (
    <dialog
      ref={ref}
      aria-labelledby={title ? titleId : undefined}
      aria-label={title ? undefined : closeLabel}
      data-testid={testId}
      className={dialogClasses({ size, className })}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onPointerDown={(event) => {
        pointerDownOnBackdrop.current = event.target === ref.current;
      }}
      onClick={(event) => {
        if (pointerDownOnBackdrop.current && event.target === ref.current) {
          onClose();
        }
        pointerDownOnBackdrop.current = false;
      }}
    >
      <div className="zz-dialog__surface">
        {title || closeLabel ? (
          <header className="zz-dialog__header">
            {title ? (
              <h2 id={titleId} className="zz-dialog__title">
                {title}
              </h2>
            ) : (
              <span />
            )}
            {closeLabel ? (
              <button
                type="button"
                className="zz-icon-btn zz-btn--ghost zz-icon-btn--sm zz-dialog__close"
                aria-label={closeLabel}
                onClick={onClose}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    d="M6 6l12 12M18 6L6 18"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            ) : null}
          </header>
        ) : null}
        {description ? <p className="zz-dialog__desc">{description}</p> : null}
        {children}
        {footer ? <footer className="zz-dialog__footer">{footer}</footer> : null}
      </div>
    </dialog>
  );
}

export function Tag({ label, tone = "neutral", removable = false, className, onRemove }: TagProps) {
  return (
    <span className={tagClasses({ tone, className })}>
      <span>{label}</span>
      {removable ? (
        <button
          type="button"
          className="zz-tag__remove"
          aria-label={COMMON_COPY.remove}
          onClick={onRemove}
        >
          ×
        </button>
      ) : null}
    </span>
  );
}

export function StatusChip({ tone, label, dot = false, className }: StatusChipProps) {
  return (
    <span className={statusChipClasses({ tone, className })}>
      {dot ? <span className="zz-status-chip__dot" aria-hidden="true" /> : null}
      <span>{label}</span>
    </span>
  );
}

export function Notice({
  tone,
  variant = "inline",
  message,
  detail,
  actionLabel,
  onAction,
  onClose,
  className,
}: NoticeProps) {
  return (
    <div
      role={tone === "bad" ? "alert" : "status"}
      className={noticeClasses({ tone, variant, className })}
    >
      <div className="zz-notice__body">
        <p className="zz-notice__message">{message}</p>
        {detail ? <p className="zz-notice__detail">{detail}</p> : null}
      </div>
      {actionLabel || onClose ? (
        <div className="zz-notice__actions">
          {actionLabel && onAction ? (
            <button type="button" className="zz-btn zz-btn--ghost zz-btn--sm" onClick={onAction}>
              {actionLabel}
            </button>
          ) : null}
          {onClose ? (
            <button
              type="button"
              className="zz-icon-btn zz-btn--ghost zz-icon-btn--sm"
              aria-label={COMMON_COPY.close}
              onClick={onClose}
            >
              ×
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function Empty({
  title,
  description,
  icon,
  action,
  align = "center",
  className,
}: EmptyProps) {
  return (
    <div className={emptyClasses({ align, className })}>
      {icon ? (
        <div className="zz-empty__icon" aria-hidden="true">
          {icon}
        </div>
      ) : null}
      <div className="zz-empty__title">{title}</div>
      {description ? <div className="zz-empty__desc">{description}</div> : null}
      {action ? <div className="zz-empty__action">{action}</div> : null}
    </div>
  );
}

export function Skeleton({ variant = "text", width, height, lines = 1, className }: SkeletonProps) {
  const style = {
    width: typeof width === "number" ? `${width}px` : width,
    height: typeof height === "number" ? `${height}px` : height,
  };

  if (variant === "text" && lines > 1) {
    return (
      <div className={cx("zz-skeleton-group", className)} aria-hidden="true">
        {Array.from({ length: lines }, (_, index) => (
          <span
            key={index}
            className={skeletonClasses({ variant })}
            style={{
              ...style,
              width: index === lines - 1 && !width ? "72%" : style.width,
            }}
          />
        ))}
      </div>
    );
  }

  return (
    <span className={skeletonClasses({ variant, className })} style={style} aria-hidden="true" />
  );
}

export function Spinner({ size = "md", label = COMMON_COPY.loading, className }: SpinnerProps) {
  return <span role="status" aria-label={label} className={spinnerClasses({ size, className })} />;
}
