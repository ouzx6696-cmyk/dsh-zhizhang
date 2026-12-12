/** Bound outstanding filesystem requests while retaining input order. */
export async function mapFiles<T, R>(
  items: readonly T[],
  read: (item: T) => Promise<R>,
  limit = 16,
): Promise<R[]> {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError("Invalid file concurrency");
  const output = new Array<R>(items.length);
  const pending = items.entries();
  let failed = false;
  async function worker() {
    for (const [index, item] of pending) {
      if (failed) return;
      try {
        output[index] = await read(item);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(items.length, limit) }, worker));
  return output;
}
