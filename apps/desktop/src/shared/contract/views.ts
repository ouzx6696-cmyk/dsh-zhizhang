export interface SkillSummaryView {
  id: string;
  name: string;
  command: string;
  description: string;
  mode: string;
  phase?: string;
  when?: string;
  defaultSubagent?: string;
  styleOverlay: boolean;
  references: string[];
  source: "builtin" | "user" | "workspace" | "external";
  enabled?: boolean;
  compat?: "native" | "adapted";
  allowedTools?: string[];
}

export interface SkillDiagnosticView {
  dir: string;
  file: string;
  source: string;
  reason: string;
}

export interface SkillDetailView {
  skill: SkillSummaryView;
  content: string;
  references: Record<string, string>;
}

export interface StylePackView {
  id: string;
  name: string;
  description: string;
  mode: string;
  source: "builtin" | "user";
}

export interface TechniqueCardView {
  id: string;
  title: string;
  category: string;
  pattern: string;
  example: string;
  usage: string;
  layer?: "book" | "arc" | "unit" | "chapter" | "scene" | "line";
  dimension?: "structure" | "character" | "rhythm" | "hook" | "prose" | "commercial";
  readerWant?: string;
  emotionArc?: string;
  dramaticUnit?: string;
  replaceables?: string[];
  mustNotCopy?: string[];
  transfer?: string;
  failWhen?: string;
  steps?: string[];
  bannedDiction?: string[];
  quoteStatus?: "verified" | "partial" | "unverified";
  quoteLine?: number;
}

export interface ReferenceBindingView {
  sourceId: string;
  cardIds: string[];
  scope?: "work" | "chapter";
  chapterId?: string;
  boundAt: string;
}
