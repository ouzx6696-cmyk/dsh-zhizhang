const CJK_DENSITY_BY_FAMILY: ReadonlyArray<readonly [RegExp, number]> = [
  [/(qwen|deepseek|glm|moonshot|kimi|doubao|gpt-4o|gpt-5|o1|o3|o4)/i, 0.68],
  [/claude/i, 1.15],
  [/gemini/i, 0.75],
];

function cjkWeightForModel(model?: string): number {
  if (!model) return 1;
  for (const [pattern, weight] of CJK_DENSITY_BY_FAMILY) {
    if (pattern.test(model)) return weight;
  }
  return 1;
}

export function estimateTokensRaw(text: string, model?: string): number {
  const cjkWeight = cjkWeightForModel(model);
  let total = 0;
  for (let i = 0; i < text.length; i++) {
    total += text.charCodeAt(i) > 127 ? cjkWeight : 0.25;
  }
  return Math.ceil(total);
}
