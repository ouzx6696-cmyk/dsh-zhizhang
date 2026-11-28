import { API_LABELS, COMMON_COPY, CRASH_COPY, UNLOAD_COPY, formatCost } from "./common.js";
import { DESKTOP_COPY } from "./desktop.js";
import { ERROR_COPY } from "./errors.js";
import { WORKBENCH_COPY } from "./workbench.js";

export {
  API_LABELS,
  COMMON_COPY,
  CRASH_COPY,
  DESKTOP_COPY,
  ERROR_COPY,
  UNLOAD_COPY,
  WORKBENCH_COPY,
  formatCost,
};

export const COPY = COMMON_COPY;
export type CopyKey = keyof typeof COPY;
