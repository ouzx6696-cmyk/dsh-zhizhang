import React from "react";
import { Search } from "lucide-react";
import { WORKBENCH_COPY as W } from "@zhizhang/ui/copy";

export function RailSearch({
  label,
  query,
  onChange,
  matches,
}: {
  label: string;
  query: string;
  onChange: (value: string) => void;
  matches: number;
}) {
  return (
    <div className="zz-rail-search">
      <Search size={14} aria-hidden="true" />
      <input
        type="search"
        placeholder={label}
        aria-label={label}
        data-testid="rail-search"
        value={query}
        onChange={(e) => onChange(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape" && query) {
            e.preventDefault();
            e.stopPropagation();
            onChange("");
          } else if (e.key === "ArrowDown") {
            const item = e.currentTarget
              .closest(".zz-nav-body")
              ?.querySelector<HTMLButtonElement>('button[role="option"]');
            if (item) {
              e.preventDefault();
              item.focus();
            }
          }
        }}
      />
      <span role="status">{query.trim() ? W.list.results(matches) : null}</span>
    </div>
  );
}
