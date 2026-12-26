import type { FactScope } from "./types.js";

/** 旧记录没有有效期或确认标记，保持原有的章号判定。 */
export function appliesAt(row: FactScope, position: number): boolean {
  return (
    (row.confirmation === undefined || row.confirmation === "confirmed") &&
    (row.validFrom === undefined || row.validFrom <= position) &&
    (row.validUntil === undefined || position <= row.validUntil)
  );
}
