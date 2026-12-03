import type {
  KernelStageId,
  KernelStageMetric,
  PipelineLink,
  PipelineNode,
  PipelineNodeStatus,
} from "./dashboard-model";

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | number>,
  text?: string,
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, String(v));
    }
  }
  if (text !== undefined) el.textContent = text;
  return el;
}

function metricFillVar(tone: KernelStageMetric["tone"]): string {
  switch (tone) {
    case "ok":
      return "var(--zz-ok)";
    case "run":
      return "var(--zz-run)";
    case "active":
      return "var(--zz-accent)";
    default:
      return "var(--zz-border-strong)";
  }
}

function nodeStrokeVar(status: PipelineNodeStatus): string {
  switch (status) {
    case "done":
      return "var(--zz-ok)";
    case "running":
      return "var(--zz-run)";
    case "awaiting":
      return "var(--zz-decide)";
    case "paused":
      return "var(--zz-warn)";
    case "failed":
      return "var(--zz-bad)";
    default:
      return "var(--zz-border-strong)";
  }
}

function nodeFillVar(status: PipelineNodeStatus): string {
  switch (status) {
    case "done":
      return "var(--zz-ok)";
    case "running":
      return "var(--zz-run)";
    case "awaiting":
      return "var(--zz-decide)";
    case "paused":
      return "var(--zz-warn-soft)";
    case "failed":
      return "var(--zz-bad-soft)";
    default:
      return "var(--zz-paper)";
  }
}

/** 原生 SVG 渲染左栏：拆解 / 整理 / 填充三段式书卷进度仪表（零外部依赖）。 */
export function renderKernelProgressSvg(
  root: SVGSVGElement,
  metrics: readonly KernelStageMetric[],
  onSelect: (id: KernelStageId) => void,
): void {
  const width = 456;
  const height = 58;
  root.setAttribute("viewBox", `0 0 ${width} ${height}`);
  root.setAttribute("preserveAspectRatio", "xMinYMid meet");
  root.replaceChildren();

  const colWidth = 140;
  const colGap = 18;
  const barWidth = colWidth;
  const barY = 24;
  const barHeight = 5;

  metrics.forEach((d, i) => {
    const g = svgEl("g", {
      class: "zz-d3-metric",
      transform: `translate(${i * (colWidth + colGap)}, 0)`,
    });
    g.style.cursor = "pointer";
    g.addEventListener("click", () => onSelect(d.id));

    g.append(
      svgEl("title", undefined, `${d.label} ${d.countText} · ${d.hint}`),
      svgEl("text", { x: 0, y: 15, class: "zz-d3-metric__label" }, d.label),
      svgEl(
        "text",
        { x: barWidth, y: 15, "text-anchor": "end", class: "zz-d3-metric__value" },
        d.countText,
      ),
      svgEl("rect", {
        x: 0,
        y: barY,
        width: barWidth,
        height: barHeight,
        rx: 2.5,
        fill: "var(--zz-surface-2)",
      }),
    );

    const fillW = Math.max(
      d.percent > 0 ? 6 : 0,
      (Math.min(100, Math.max(0, d.percent)) / 100) * barWidth,
    );
    const bar = svgEl("rect", {
      x: 0,
      y: barY,
      width: fillW,
      height: barHeight,
      rx: 2.5,
      fill: metricFillVar(d.tone),
    });
    bar.style.transition = "width 280ms var(--zz-ease)";
    g.append(
      bar,
      svgEl(
        "text",
        { x: 0, y: 46, class: "zz-d3-metric__hint" },
        d.hint.length > 18 ? `${d.hint.slice(0, 17)}…` : d.hint,
      ),
    );
    root.append(g);
  });
}

/** 原生 SVG 渲染右栏：Agent 流水线有向节点图（零外部依赖）。 */
export function renderPipelineGraphSvg(
  root: SVGSVGElement,
  nodes: readonly PipelineNode[],
  links: readonly PipelineLink[],
  nodeStateLabels: Readonly<Record<PipelineNodeStatus, string>>,
  onClickNode: () => void,
): void {
  const width = 468;
  const height = 58;
  root.setAttribute("viewBox", `0 0 ${width} ${height}`);
  root.setAttribute("preserveAspectRatio", "xMidYMid meet");
  root.replaceChildren();

  if (nodes.length === 0) return;

  const padX = nodes.length <= 3 ? 64 : 36;
  const span = width - padX * 2;
  const centerY = 20;
  const nodeMap = new Map<string, { x: number; y: number; node: PipelineNode }>();
  nodes.forEach((node, idx) => {
    const x = nodes.length === 1 ? width / 2 : padX + (span * idx) / (nodes.length - 1);
    nodeMap.set(node.id, { x, y: centerY, node });
  });

  for (const link of links) {
    const src = nodeMap.get(link.source);
    const dst = nodeMap.get(link.target);
    if (!src || !dst) continue;
    const activeOrDone = link.completed || link.active;
    root.append(
      svgEl("line", {
        class: "zz-d3-link",
        x1: src.x + 12.5,
        y1: src.y,
        x2: dst.x - 12.5,
        y2: dst.y,
        stroke: link.completed
          ? "var(--zz-ok)"
          : link.active
            ? "var(--zz-run)"
            : "var(--zz-border-strong)",
        "stroke-width": activeOrDone ? 2 : 1.25,
        ...(activeOrDone ? {} : { "stroke-dasharray": "3 3" }),
      }),
    );
  }

  for (const node of nodes) {
    const pos = nodeMap.get(node.id);
    if (!pos) continue;
    const g = svgEl("g", {
      class: `zz-d3-node zz-d3-node--${node.status}`,
      transform: `translate(${pos.x}, ${pos.y})`,
    });
    g.style.cursor = "pointer";
    g.addEventListener("click", onClickNode);
    g.append(svgEl("title", undefined, `${node.label} · ${nodeStateLabels[node.status]}`));

    if (node.status === "running" || node.status === "awaiting") {
      g.append(
        svgEl("circle", {
          r: 15.5,
          fill: "none",
          stroke: nodeStrokeVar(node.status),
          "stroke-width": 1.5,
          class: "zz-d3-node__halo",
        }),
      );
    }

    const inverted =
      node.status === "done" || node.status === "running" || node.status === "awaiting";
    g.append(
      svgEl("circle", {
        r: 10.5,
        fill: nodeFillVar(node.status),
        stroke: nodeStrokeVar(node.status),
        "stroke-width": 1.5,
      }),
      svgEl(
        "text",
        {
          "text-anchor": "middle",
          dy: "0.35em",
          class: inverted ? "zz-d3-node__index zz-d3-node__index--inv" : "zz-d3-node__index",
        },
        node.status === "done" ? "✓" : String(node.index + 1),
      ),
      svgEl(
        "text",
        {
          y: 25,
          "text-anchor": "middle",
          class:
            node.status === "running" || node.status === "awaiting"
              ? "zz-d3-node__label zz-d3-node__label--active"
              : "zz-d3-node__label",
        },
        node.label,
      ),
    );
    root.append(g);
  }
}
