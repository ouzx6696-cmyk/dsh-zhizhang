export function estimateTokensRaw(text: string): number {
  let total = 0;
  for (let i = 0; i < text.length; i++) {
    total += text.charCodeAt(i) > 127 ? 1 : 0.25;
  }
  return Math.ceil(total);
}
