import React, { useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { Button, Empty, StatusChip } from "@zhizhang/ui/primitives";
import { TOUTIAO_DELIVERED, statusChipTone, statusLabel } from "@zhizhang/ui/status";
import type { ArticleRowView } from "@zhizhang/toutiao/view";

export function ToutiaoLedger({
  rows,
  readonly = false,
  onOpen,
  onCreate,
}: {
  rows: readonly ArticleRowView[];
  readonly?: boolean;
  onOpen: (id: string) => void;
  onCreate?: () => void;
}) {
  const [query, setQuery] = useState("");

  const delivered = useMemo(
    () => rows.filter((r) => r.status === TOUTIAO_DELIVERED).length,
    [rows],
  );
  const avgQa = useMemo(() => {
    const scored = rows.filter((r) => typeof r.qaScore === "number");
    if (!scored.length) return "—";
    const sum = scored.reduce((acc, r) => acc + (r.qaScore ?? 0), 0);
    return Math.round(sum / scored.length);
  }, [rows]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        (r.title || r.id).toLowerCase().includes(q) ||
        r.genre.toLowerCase().includes(q) ||
        statusLabel("toutiao", r.status).toLowerCase().includes(q),
    );
  }, [rows, query]);

  return (
    <section className="zz-board" data-testid="board" aria-label={C.topbar.viewLedger}>
      <header className="zz-board__stats">
        <div className="zz-board__stat">
          <span>{C.toutiao.ledgerTotal}</span>
          <strong className="zz-tabular">{rows.length}</strong>
        </div>
        <div className="zz-board__stat">
          <span>{C.toutiao.ledgerDelivered}</span>
          <strong className="zz-tabular">{delivered}</strong>
        </div>
        <div className="zz-board__stat">
          <span>{C.toutiao.ledgerAvgQa}</span>
          <strong className="zz-tabular">{avgQa}</strong>
        </div>
      </header>
      <div className="zz-board__toolbar">
        <input
          type="search"
          className="zz-input"
          style={{ maxWidth: 280 }}
          aria-label={C.toutiao.ledgerSearch}
          placeholder={C.toutiao.ledgerSearch}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {onCreate ? (
          <Button size="sm" variant="primary" disabled={readonly} onClick={onCreate}>
            <Plus size={13} aria-hidden="true" />
            {C.create.newArticle}
          </Button>
        ) : null}
      </div>
      {visible.length ? (
        <div className="zz-board__sheet">
          <table className="zz-table">
            <thead>
              <tr>
                <th>{C.toutiao.title}</th>
                <th>{C.toutiao.genre}</th>
                <th className="zz-table__num">{C.toutiao.qa}</th>
                <th>{C.fanqie.status}</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => (
                <tr
                  key={row.id}
                  data-testid="board-row"
                  data-article-id={row.id}
                  data-status={row.status}
                >
                  <td>
                    <button type="button" className="zz-link" onClick={() => onOpen(row.id)}>
                      {row.title || row.id}
                    </button>
                  </td>
                  <td>{row.genre}</td>
                  <td className="zz-table__num">{row.qaScore ?? "—"}</td>
                  <td>
                    <StatusChip
                      tone={statusChipTone("toutiao", row.status)}
                      label={statusLabel("toutiao", row.status)}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty title={C.toutiao.emptyLedger} />
      )}
    </section>
  );
}
