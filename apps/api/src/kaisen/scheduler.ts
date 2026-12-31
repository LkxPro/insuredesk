import { isExternalRole } from "@insuredesk/shared";
import { prisma } from "../db.ts";

import { makeBatch } from "./batches.ts";
import { config, enabled, log } from "./core.ts";
import { runOA } from "./oa.ts";
export async function tick(now = new Date()) {
  if (!enabled()) return;
  const c = await config(prisma);
  if (c.paused) return;
  if (c.alerts) {
    await prisma.$transaction(
      async (tx) => {
        const bs = await tx.ksBatch.findMany({
          where: {
            state: "submitted",
            submittedAt: { lte: new Date(now.getTime() - c.remindMinutes * 60000) },
            remindedAt: null,
          },
          take: 20,
        });
        if (!bs.length) return;
        const recipients = await tx.user.findMany({
          where: {
            active: true,
            role: { OR: [{ system: true }, { permissions: { has: "payout.manage" } }] },
          },
          select: { id: true, role: { select: { permissions: true, system: true } } },
        });
        if (!recipients.length) return;
        for (const b of bs) {
          if (
            !(
              await tx.ksBatch.updateMany({
                where: { id: b.id, state: "submitted", remindedAt: null },
                data: { remindedAt: now },
              })
            ).count
          )
            continue;
          await tx.appNotification.createMany({
            data: recipients
              .filter((r) => !isExternalRole(r.role))
              .map((r) => ({
                type: "ops_alert",
                targetUserId: r.id,
                createdAt: now,
                title: "凯森 OA 审批超时",
                content: "请核实批次 " + b.id + " 的审批进度，勿重复提报。",
              })),
          });
          await log(tx, "scheduler", "提醒核实 OA", "请核对审批和回单", { batchId: b.id });
        }
      },
      { timeout: 15000 },
    );
  }
  try {
    if (c.autoBatch) for (let n = 0; n < 10; n++) if (!(await makeBatch(null, now))) break;
  } finally {
    await runOA(c, now);
  }
}
export function startScheduler() {
  let running: Promise<void> | undefined;
  const task = () => {
    if (!running)
      running = tick()
        .catch(() => console.warn("凯森调度异常，请核实授权与批次状态"))
        .finally(() => {
          running = undefined;
        });
  };
  task();
  const timer = setInterval(task, 30000);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await running;
  };
}
