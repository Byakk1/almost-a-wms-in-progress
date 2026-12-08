import 'dotenv/config';
import * as fs from 'node:fs';
import { PrismaService } from '../src/prisma/prisma.service';
import { OperationLogService } from '../src/common/operation-log.service';

/**
 * Bulk-import real location coordinates (zone, row, col, floor, pickSeq) from CSV.
 *
 * CSV format (header required):
 *   code,zone,row,col,floor,pickSeq
 *   A-01-01,A,01,1,1,10
 *
 * Usage:
 *   npx ts-node scripts/import-location-coords.ts --file ./coords.csv          # dry-run (default)
 *   npx ts-node scripts/import-location-coords.ts --file ./coords.csv --apply  # commit updates + opLog
 */

interface CoordRow {
  line: number;
  code: string;
  zone: string;
  row: string;
  col: number;
  floor: number;
  pickSeq: number | null;
}

function parseCsv(filePath: string): CoordRow[] {
  const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) throw new Error('CSV 至少需要表头和 1 行数据');

  const headers = lines[0].split(',').map((h) => h.trim());
  const idx = (name: string) => headers.indexOf(name);
  for (const req of ['code', 'zone', 'row', 'col', 'floor']) {
    if (idx(req) < 0) throw new Error(`CSV 缺少必填列: ${req}`);
  }
  const pickIdx = idx('pickSeq');

  const rows: CoordRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = lines[i].split(',').map((c) => c.trim());
    const code = cells[idx('code')] ?? '';
    const zone = cells[idx('zone')] ?? '';
    const row = cells[idx('row')] ?? '';
    const col = Number(cells[idx('col')]);
    const floor = Number(cells[idx('floor')]);
    const pickRaw = pickIdx >= 0 ? cells[pickIdx] : '';
    const pickSeq = pickRaw ? Number(pickRaw) : null;

    if (!code || !zone || !row) throw new Error(`第 ${i + 1} 行存在空必填字段 (code/zone/row)`);
    if (!Number.isInteger(col) || col < 1) throw new Error(`第 ${i + 1} 行 col 非正整数: ${cells[idx('col')]}`);
    if (!Number.isInteger(floor) || floor < 1) throw new Error(`第 ${i + 1} 行 floor 非正整数: ${cells[idx('floor')]}`);
    if (pickSeq !== null && (!Number.isInteger(pickSeq) || pickSeq < 1)) {
      throw new Error(`第 ${i + 1} 行 pickSeq 非正整数: ${pickRaw}`);
    }
    rows.push({ line: i + 1, code, zone, row, col, floor, pickSeq });
  }
  return rows;
}

async function main() {
  const args = process.argv.slice(2);
  const fileArgIdx = args.indexOf('--file');
  if (fileArgIdx < 0 || !args[fileArgIdx + 1]) {
    throw new Error('请通过 --file <path> 指定 CSV 文件路径');
  }
  const apply = args.includes('--apply');
  const rows = parseCsv(args[fileArgIdx + 1]);

  const prisma = new PrismaService();
  await prisma.$connect();
  const opLog = new OperationLogService(prisma);

  try {
    const existing = await prisma.location.findMany({
      where: { code: { in: rows.map((r) => r.code) } },
    });
    const byCode = new Map(existing.map((l) => [l.code, l]));
    const missing = rows.filter((r) => !byCode.has(r.code));
    if (missing.length > 0) {
      throw new Error(`以下库位编码不存在: ${missing.map((m) => m.code).join(', ')}`);
    }

    console.log(`${apply ? '[APPLY]' : '[DRY-RUN]'} Verified ${rows.length} rows against database.`);
    if (!apply) {
      for (const r of rows.slice(0, 10)) {
        const cur = byCode.get(r.code)!;
        console.log(`  ${r.code}: (${cur.zone},${cur.row},${cur.col},${cur.floor},seq=${cur.pickSeq}) -> (${r.zone},${r.row},${r.col},${r.floor},seq=${r.pickSeq})`);
      }
      return;
    }

    await prisma.$transaction(async (tx) => {
      for (const r of rows) {
        const cur = byCode.get(r.code)!;
        const updated = await tx.location.update({
          where: { id: cur.id },
          data: { zone: r.zone, row: r.row, col: r.col, floor: r.floor, pickSeq: r.pickSeq },
        });
        await opLog.log(
          {
            entityType: 'LOCATION',
            entityId: cur.id,
            action: 'UPDATE',
            beforeData: { code: cur.code, zone: cur.zone, row: cur.row, col: cur.col, floor: cur.floor, pickSeq: cur.pickSeq },
            afterData: { code: updated.code, zone: updated.zone, row: updated.row, col: updated.col, floor: updated.floor, pickSeq: updated.pickSeq },
            description: `批量导入库位坐标 ${updated.code}`,
          },
          tx,
        );
      }
    });
    console.log(`OK: updated ${rows.length} locations.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error('IMPORT ERROR:', e?.message ?? e);
  process.exit(1);
});
