export interface ModelPrice {
  inputPer1M: number;
  outputPer1M: number;
  cachedInputPer1M?: number;
  cacheWritePer1M?: number;
  currency?: string;
}

export interface TokenUsage {
  input: number;
  cachedInput?: number;
  cacheWrite?: number;
  output: number;
}

export function calculateCost(usage: TokenUsage, price?: ModelPrice | null): number | null {
  if (!price) return null;
  const uncachedInput = Math.max(0, usage.input);
  const cached = Math.max(0, usage.cachedInput ?? 0);
  const cacheWrite = Math.max(0, usage.cacheWrite ?? 0);
  const inputCost = (uncachedInput / 1_000_000) * price.inputPer1M;
  const cachedRate = price.cachedInputPer1M ?? price.inputPer1M;
  const cacheWriteRate = price.cacheWritePer1M ?? price.inputPer1M;
  const cachedCost = (cached / 1_000_000) * cachedRate;
  const cacheWriteCost = (cacheWrite / 1_000_000) * cacheWriteRate;
  const outputCost = (Math.max(0, usage.output) / 1_000_000) * price.outputPer1M;
  return inputCost + cachedCost + cacheWriteCost + outputCost;
}
