import { useEffect, useSyncExternalStore } from "react";
import type { AppearanceSettings } from "../../shared/settings";

function subscribeSystemDark(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}

function getSystemDark(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function useSystemDark(): boolean {
  return useSyncExternalStore(subscribeSystemDark, getSystemDark, () => false);
}

/** 稿纸字号与行长的可用范围（设置里滑块同一口径）。 */
export const PAPER_SIZE = { min: 16, max: 24 } as const;
export const PAPER_MEASURE = { min: 34, max: 40 } as const;

const clamp = (value: number, range: { min: number; max: number }) =>
  Math.min(range.max, Math.max(range.min, Math.round(value)));

/**
 * 外观设置落到根元素属性与稿纸令牌：
 * 主题（夜灯 / 晨光）、正文字体、段落样式（data-paragraph）、缩放布局；
 * 正文字号写 --zz-body-size（只作用于稿纸，不动界面字阶），行长写 --zz-paper-measure（字数），
 * 阅读态与编辑态共用这两个变量。
 */
export function useAppearance(appearance: AppearanceSettings | undefined): void {
  useEffect(() => {
    if (!appearance) return;
    const root = document.documentElement;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const setTheme = (next: "night" | "day") => {
      try {
        window.localStorage?.setItem("zz.theme.v1", next);
      } catch {
        /* ignore */
      }
      const prev = root.dataset.theme;
      if (!prev || prev === next || motion.matches || !document.startViewTransition) {
        root.dataset.theme = next;
        return;
      }
      // 切换日夜主题时整屏柔和淡入淡出，避免各面板逐个闪变；
      // 过渡被中止（连续切换、页面隐藏）时主题已在回调里落地，吞掉 rejection 免得冒成全局报错
      const transition = document.startViewTransition(() => {
        root.dataset.theme = next;
      });
      transition.ready.catch(() => undefined);
      transition.finished.catch(() => undefined);
    };
    const apply = () => {
      const dark = appearance.theme === "system" ? media.matches : appearance.theme === "dark";
      setTheme(dark ? "night" : "day");
      root.dataset.font = appearance.font;
      root.dataset.paragraph = appearance.paragraphStyle;
      root.dataset.layout = appearance.layout;
      root.dataset.transparency = appearance.reducedTransparency ? "reduced" : "normal";
      root.style.setProperty("--zz-body-size", `${clamp(appearance.fontSize, PAPER_SIZE)}px`);
      root.style.setProperty(
        "--zz-paper-measure",
        String(clamp(appearance.measureChars, PAPER_MEASURE)),
      );
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [appearance]);
}
