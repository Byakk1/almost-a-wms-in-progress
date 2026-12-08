import 'reflect-metadata';
import 'dotenv/config';
import { PrismaService } from '../src/prisma/prisma.service';
import { OperationLogService } from '../src/common/operation-log.service';
import { StorageSnapshotService } from '../src/storage/storage-snapshot.service';

// External scheduler entrypoint for daily storage snapshots + missed-day detection.
//   npx ts-node scripts/take-storage-snapshot.ts                 # take today's snapshot
//   npx ts-node scripts/take-storage-snapshot.ts --check-gaps    # take + check last 7 days (exit 2 on gaps)
//   npx ts-node scripts/take-storage-snapshot.ts --check-only --days=14
//
// Exit codes:
//   0 = healthy (snapshot taken or already present; no missed days if gap check enabled)
//   1 = execution / DB error
//   2 = missed snapshot day(s) detected in lookback window (alert operator)
async function main() {
  const args = process.argv.slice(2);
  const checkOnly = args.includes('--check-only');
  const checkGaps = checkOnly || args.includes('--check-gaps');
  const daysArg = args.find((a) => a.startsWith('--days='));
  const lookbackDays = daysArg ? Number(daysArg.slice('--days='.length)) : 7;
  if (!Number.isFinite(lookbackDays) || lookbackDays < 1 || lookbackDays > 90) {
    console.error('[ERROR] --days must be an integer between 1 and 90');
    process.exit(1);
  }

  const prisma = new PrismaService();
  await prisma.$connect();
  try {
    const svc = new StorageSnapshotService(prisma, new OperationLogService(prisma));
    const snapshot = checkOnly ? null : await svc.take();
    const gapCheck = checkGaps ? await svc.checkGaps(Math.trunc(lookbackDays)) : null;

    if (checkGaps) {
      console.log(JSON.stringify({ snapshot, gapCheck }));
      if (gapCheck && !gapCheck.ok) {
        console.error(
          `[ALERT] Missing storage snapshot day(s) in [${gapCheck.from}..${gapCheck.to}] (${gapCheck.timeZone}): ${gapCheck.missingDays.join(', ')}`,
        );
        process.exitCode = 2;
      }
    } else {
      console.log(JSON.stringify(snapshot));
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
