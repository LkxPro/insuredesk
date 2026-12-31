import { prisma } from "../../apps/api/src/db.ts";
import { boxed } from "../../apps/api/src/kaisen/core.ts";

const url = new URL(process.env.DATABASE_URL ?? "");
if (
  process.env.INSUREDESK_RELEASE_DEMO !== "1" ||
  !["127.0.0.1", "localhost"].includes(url.hostname)
)
  throw new Error("Local demo only");

const user = await prisma.user.findUniqueOrThrow({
  where: { username: process.env.SCREENSHOT_USERNAME ?? "admin" },
  include: { role: true },
});
const curPerms = Array.isArray(user.role.permissions) ? user.role.permissions : [];
const nextPerms = [
  ...new Set([...curPerms, "payout.manage", "payout.proof", "payout.reveal", "payout.export"]),
];
await prisma.role.update({ where: { id: user.roleId }, data: { permissions: nextPerms } });

const kind = await prisma.ticketKind.upsert({
  where: { key: "refund_exception" },
  update: {},
  create: { key: "refund_exception", name: "退费异常", displayOrder: 2 },
});

const demos = [
  { id: "demo-ks-fol-1", holder: "张三", amount: "288.00", stage: "collect", endor: "DEMO-KS-F1" },
  { id: "demo-ks-fol-2", holder: "李四", amount: "156.50", stage: "wait", endor: "DEMO-KS-F2" },
  { id: "demo-ks-fol-3", holder: "王五", amount: "320.00", stage: "failed", endor: "DEMO-KS-F3" },
  { id: "demo-ks-fol-4", holder: "赵六", amount: "188.00", stage: "paid", endor: "DEMO-KS-F4" },
  { id: "demo-ks-fol-5", holder: "周七", amount: "95.00", stage: "review", endor: "DEMO-KS-F5" },
] as const;

for (const [i, d] of demos.entries()) {
  const now = new Date(Date.now() - 60000 * (10 + i * 15));
  await prisma.ticket.upsert({
    where: { id: d.id },
    create: {
      id: d.id,
      source: "jb-insurance",
      kindId: kind.id,
      assigneeId: user.id,
      status: "assigned",
      assignedAt: now,
      createdAt: now,
      updatedAt: now,
      slaAnchorAt: now,
    },
    update: { assigneeId: user.id, status: "assigned" },
  });
  await prisma.ticketRefundDetail.upsert({
    where: { ticketId: d.id },
    create: {
      ticketId: d.id,
      platform: "jb-insurance",
      sysOrderId: `SYS-${d.endor}`,
      endorNo: d.endor,
      workOrderType: "卡异常-退费失败",
      expectedAmount: d.amount,
      holderName: d.holder,
      holderPhone: `1380013800${i + 1}`,
      policyNo: `ZA20261231000${i + 1}`,
      refundTrades: [{ tradeNo: "1", payNo: `PAY-F${i + 1}`, expectedAmount: d.amount }],
      refundCreateTime: now,
    },
    update: { holderName: d.holder, expectedAmount: d.amount },
  });
  await prisma.ksCase.upsert({
    where: { ticketId: d.id },
    create: {
      ticketId: d.id,
      stage: d.stage,
      entity: "凯森",
      payChannel: "度小满",
      mode: "negotiated",
    },
    update: { stage: d.stage, entity: "凯森", payChannel: "度小满", mode: "negotiated" },
  });
}

// Keep unused import check clean when KS_SECRET is configured
void boxed;
await prisma.$disconnect();
