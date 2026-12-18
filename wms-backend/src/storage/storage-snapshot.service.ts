import { Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { isUniqueViolation } from '../common/doc-no';
import {
  addDays,
  dayDiff,
  isoDay,
  localDayUtc,
  resolveSnapshotTimezone,
  unitVolumeCbm,
} from './storage-types';

/**
 * Daily stock snapshot: what each customer held, and how old it was, on each day.
 *
 * Storage is priced per CBM·day by age band, and `Inventory` only knows the
 * present. A snapshot can therefore only be taken on its own day; a day that
 * passed without one cannot be reconstructed, and the bill treats it as missing.
 *
 * A day is taken once. Volume is frozen from the product's dimensions as they
 * were that day, so a bill re-run later reads the same figures.
 *
 * Age: day 1 is the local calendar day (in `SNAPSHOT_TIMEZONE`/`BILLING_TIMEZONE`,
 * defaulting to UTC) the stock was shelved (`inboundDate`).
 */
@Injectable()
export class StorageSnapshotService {
  private readonly logger = new Logger(StorageSnapshotService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private prisma: PrismaService,
    @Optional() private readonly opLog?: OperationLogService,
  ) {}

  /** Snapshot the day `now` falls on. Returns taken=false when that day exists. */
  async take(now: Date = new Date()) {
    const tz = resolveSnapshotTimezone();
    const snapshotDate = localDayUtc(now, tz);
    const done = await this.prisma.inventorySnapshotRun.findUnique({ where: { snapshotDate } });
    if (done) return { snapshotDate: isoDay(snapshotDate), taken: false, rowCount: done.rowCount };

    try {
      return await this.prisma.$transaction(async (tx) => {
        // Created first: the primary key refuses a concurrent run for the same day.
        await tx.inventorySnapshotRun.create({ data: { snapshotDate } });

        const stock = await tx.inventory.findMany({
          where: { totalQty: { gt: 0 } },
          include: { product: { select: { length: true, width: true, height: true, dimensionUnit: true } } },
        });
        const rows = stock.map((s) => {
          const unit = unitVolumeCbm(s.product);
          return {
            snapshotDate,
            inventoryId: s.id,
            warehouseId: s.warehouseId,
            customerId: s.customerId,
            productId: s.productId,
            storageType: s.storageType,
            totalQty: s.totalQty,
            unitVolumeCbm: unit,
            volumeCbm: unit === null ? null : unit * s.totalQty,
            ageDays: Math.max(1, dayDiff(snapshotDate, localDayUtc(s.inboundDate ?? s.createdAt, tz)) + 1),
          };
        });
        if (rows.length) await tx.inventoryDailySnapshot.createMany({ data: rows });

        // P1-2: Also snapshot active FBA / transit LPN containers (pallets & transit cartons)
        // so whole-pallet staging never sits rent-free in the warehouse.
        let lpnRowCount = 0;
        if ((tx as any).lpnContainer?.findMany && (tx as any).lpnDailySnapshot?.createMany) {
          const containers = await (tx as any).lpnContainer.findMany({
            where: { status: { in: ['IN_STORAGE', 'STAGED'] } },
          });
          const lpnRows = containers.map((c: any) => ({
            snapshotDate,
            lpnContainerId: c.id,
            lpnCode: c.lpnCode,
            containerType: c.containerType,
            warehouseId: c.warehouseId,
            customerId: c.customerId,
            storageType: c.storageType || 'FBA',
            volumeCbm: Number(c.volumeCbm ?? 0),
            boxCount: Number(c.boxCount ?? 1),
            ageDays: Math.max(1, dayDiff(snapshotDate, localDayUtc(c.inboundDate ?? c.createdAt, tz)) + 1),
          }));
          if (lpnRows.length) {
            await (tx as any).lpnDailySnapshot.createMany({ data: lpnRows });
            lpnRowCount = lpnRows.length;
          }
        }

        const totalRows = rows.length + lpnRowCount;
        await tx.inventorySnapshotRun.update({ where: { snapshotDate }, data: { rowCount: totalRows } });
        const dateStr = isoDay(snapshotDate);
        await this.opLog?.log(
          {
            entityType: 'STORAGE_SNAPSHOT',
            entityId: dateStr,
            action: 'TAKE',
            afterData: { snapshotDate: dateStr, rowCount: totalRows, inventoryRowCount: rows.length, lpnRowCount },
            description: `仓储库存日快照 ${dateStr}（散件 ${rows.length} 行，LPN 容器 ${lpnRowCount} 行）`,
          },
          tx,
        );
        return {
          snapshotDate: dateStr,
          taken: true,
          rowCount: totalRows,
          ...(lpnRowCount > 0 ? { lpnRowCount } : {}),
        };
      }, { timeout: 60000 });
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      return { snapshotDate: isoDay(snapshotDate), taken: false, rowCount: 0 };
    }
  }

  /** Days of a YYYY-MM period, each with whether a snapshot exists. */
  async listRuns(period: string) {
    const [y, m] = period.split('-').map(Number);
    const from = new Date(Date.UTC(y, m - 1, 1));
    const to = new Date(Date.UTC(y, m, 1));
    const runs = await this.prisma.inventorySnapshotRun.findMany({
      where: { snapshotDate: { gte: from, lt: to } },
    });
    const byDay = new Map(runs.map((r) => [isoDay(r.snapshotDate), r]));
    const days: Array<{ date: string; taken: boolean; rowCount: number | null }> = [];
    for (let d = from; d < to; d = addDays(d, 1)) {
      const r = byDay.get(isoDay(d));
      days.push({ date: isoDay(d), taken: !!r, rowCount: r?.rowCount ?? null });
    }
    return days;
  }

  /**
   * Check the last `lookbackDays` local calendar days (inclusive of today) for
   * missing snapshot runs. Used by external cron/monitoring to catch missed days.
   */
  async checkGaps(lookbackDays = 7, now: Date = new Date()) {
    const daysCount = Math.min(90, Math.max(1, Math.trunc(lookbackDays) || 7));
    const timeZone = resolveSnapshotTimezone();
    const today = localDayUtc(now, timeZone);
    const from = addDays(today, -(daysCount - 1));
    const toExclusive = addDays(today, 1);

    const runs = await this.prisma.inventorySnapshotRun.findMany({
      where: { snapshotDate: { gte: from, lt: toExclusive } },
      select: { snapshotDate: true },
    });
    const takenSet = new Set(runs.map((r) => isoDay(r.snapshotDate)));
    const takenDays: string[] = [];
    const missingDays: string[] = [];
    for (let i = 0; i < daysCount; i += 1) {
      const d = isoDay(addDays(from, i));
      if (takenSet.has(d)) takenDays.push(d);
      else missingDays.push(d);
    }
    return {
      ok: missingDays.length === 0,
      timeZone,
      today: isoDay(today),
      from: isoDay(from),
      to: isoDay(today),
      lookbackDays: daysCount,
      takenCount: takenDays.length,
      missingCount: missingDays.length,
      missingDays,
    };
  }

  /**
   * Take today's snapshot now, then check hourly. Called from main.ts only, so
   * scripts and test apps that build the module never write snapshots. The hourly
   * check is what catches up after the server was down over midnight.
   */
  startSchedule() {
    const tick = () =>
      this.take()
        .then((r) => { if (r.taken) this.logger.log(`库存快照 ${r.snapshotDate}：${r.rowCount} 行`); })
        .catch((e) => this.logger.error(`库存快照失败：${e?.message ?? e}`));
    void tick();
    this.timer = setInterval(tick, 60 * 60 * 1000);
    this.timer.unref();
  }
}
