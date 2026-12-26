import type { ContextPacket } from "@zhizhang/core/agent";

/** 面向作者的装包来源说明，与模型实际收到的上下文块一一对应。 */
export interface SourceGroup {
  key: "flavor" | "arc" | "previous" | "entities" | "outline" | "other";
  label: string;
  blocks: Array<{
    id: string;
    reason: string;
    ref: string;
    kind: string;
    tokens: number;
    zone: "prefix" | "suffix";
    required: boolean;
    preview: string;
  }>;
}

const ORDER: ReadonlyArray<Omit<SourceGroup, "blocks">> = [
  { key: "flavor", label: "风味、样段与作品常量" },
  { key: "arc", label: "当幕计划、未结伏笔与近两幕总结" },
  { key: "previous", label: "同一分支前文滑窗与接续" },
  { key: "entities", label: "当章点名人物、规则与实物" },
  { key: "outline", label: "当章轻纲与草稿要求" },
  { key: "other", label: "其他已纳入材料" },
];

function groupOf(id: string, kind: string): SourceGroup["key"] {
  if (id === "l1-continuity") return "previous";
  if (id === "l6-static-core") return "flavor";
  if (id === "review-target") return "other";
  if (kind === "outline") return "outline";
  if (kind === "bible") return "entities";
  if (kind === "plan") return "arc";
  if (kind === "author") return "outline";
  if (kind === "chapter" || kind === "retrieval") return "previous";
  if (kind === "reference" || kind === "library" || kind === "source") return "other";
  return "flavor";
}

export function describeSources(packet: ContextPacket): SourceGroup[] {
  const groups = new Map<SourceGroup["key"], SourceGroup["blocks"]>();
  for (const group of ORDER) groups.set(group.key, []);
  for (const [zone, blocks] of [
    ["prefix", packet.prefix],
    ["suffix", packet.suffix],
  ] as const) {
    for (const block of blocks) {
      const key = groupOf(block.id, block.source.kind);
      groups.get(key)?.push({
        id: block.id,
        reason: block.reason,
        ref: block.source.ref,
        kind: block.source.kind,
        tokens: block.tokens,
        zone,
        required: block.required,
        preview: block.text.replace(/\s+/g, " ").trim().slice(0, 160),
      });
    }
  }
  return ORDER.map((group) => ({ ...group, blocks: groups.get(group.key) ?? [] })).filter(
    (group) => group.blocks.length > 0,
  );
}
