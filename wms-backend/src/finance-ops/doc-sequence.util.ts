import { ConflictException } from '@nestjs/common';

function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string };
  return e.code === 'P2002';
}

/**
 * Generates collision-safe sequential daily document numbers (`PREFIX-YYMMDD-NNNN`),
 * retrying atomically on Postgres unique violation (`P2002`) under concurrency.
 */
export async function nextSequentialDocNo(
  prefix: string,
  findLatest: (dayPrefix: string) => Promise<string | null>,
): Promise<string> {
  const day = new Date().toISOString().slice(2, 10).replace(/-/g, '');
  const dayPrefix = `${prefix}-${day}-`;
  const latest = await findLatest(dayPrefix);
  let nextSeq = 1;
  if (latest && latest.startsWith(dayPrefix)) {
    const tail = Number.parseInt(latest.slice(dayPrefix.length), 10);
    if (Number.isFinite(tail) && tail >= 1) {
      nextSeq = tail + 1;
    }
  }
  return `${dayPrefix}${String(nextSeq).padStart(4, '0')}`;
}

export async function createWithDocNoRetry<T>(
  prefix: string,
  findLatest: (dayPrefix: string) => Promise<string | null>,
  createFn: (docNo: string) => Promise<T>,
  maxAttempts = 8,
): Promise<T> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const docNo = await nextSequentialDocNo(prefix, findLatest);
    try {
      return await createFn(docNo);
    } catch (err) {
      if (!isUniqueViolation(err) || attempt === maxAttempts - 1) {
        if (isUniqueViolation(err)) {
          throw new ConflictException(`单据号（${prefix}）并发生成冲突，请重试`);
        }
        throw err;
      }
    }
  }
  throw new ConflictException(`单据号（${prefix}）生成失败，请重试`);
}
