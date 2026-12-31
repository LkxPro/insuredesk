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

const now = new Date();
const batchDone = "demo-ks-batch-done";
const batchSubmit = "demo-ks-batch-sub";
await prisma.ksBatch.upsert({
  where: { id: batchDone },
  create: {
    id: batchDone,
    state: "finished",
    connector: "feishu",
    oaNo: "202612310086",
    count: 2,
    total: 34450,
    createdBy: user.id,
  },
  update: { state: "finished", count: 2, total: 34450 },
});
await prisma.ksBatch.upsert({
  where: { id: batchSubmit },
  create: {
    id: batchSubmit,
    state: "submitted",
    connector: "feishu",
    oaNo: "202612310088",
    count: 1,
    total: 28800,
    createdBy: user.id,
  },
  update: { state: "submitted", count: 1, total: 28800 },
});

const items = [
  {
    tid: "demo-ks-pay-1",
    txId: "demo-ks-tx-1",
    holder: "赵六",
    method: "bank",
    cents: 18800,
    state: "paid",
    stage: "paid",
    batchId: batchDone,
    account: "6222021001198765432",
    bank: "中国建设银行",
    branch: "北京中关村支行",
    reason: null,
  },
  {
    tid: "demo-ks-pay-2",
    txId: "demo-ks-tx-2",
    holder: "李四",
    method: "bank",
    cents: 15650,
    state: "paid",
    stage: "paid",
    batchId: batchDone,
    account: "6228480018812345678",
    bank: "中国农业银行",
    branch: "广州天河支行",
    reason: null,
  },
  {
    tid: "demo-ks-pay-3",
    txId: "demo-ks-tx-3",
    holder: "张三",
    method: "bank",
    cents: 28800,
    state: "batched",
    stage: "wait",
    batchId: batchSubmit,
    account: "6225880123456789012",
    bank: "招商银行",
    branch: "深圳南山支行",
    reason: null,
  },
  {
    tid: "demo-ks-pay-4",
    txId: "demo-ks-tx-4",
    holder: "王五",
    method: "bank",
    cents: 32000,
    state: "waiting",
    stage: "wait",
    batchId: null,
    account: "6217000010098764321",
    bank: "中国工商银行",
    branch: "上海徐汇支行",
    reason: null,
  },
  {
    tid: "demo-ks-pay-5",
    txId: "demo-ks-tx-5",
    holder: "陈八",
    method: "wechat",
    cents: 12000,
    state: "paid",
    stage: "paid",
    batchId: null,
    account: "wx_demo_chen88",
    bank: "",
    branch: "",
    reason: "客户不愿提供银行卡信息",
  },
] as const;

for (const [i, item] of items.entries()) {
  const ts = new Date(now.getTime() - 60000 * (20 + i * 10));
  await prisma.ticket.upsert({
    where: { id: item.tid },
    create: {
      id: item.tid,
      source: "jb-insurance",
      kindId: kind.id,
      assigneeId: user.id,
      status: "assigned",
      assignedAt: ts,
      createdAt: ts,
      updatedAt: ts,
      slaAnchorAt: ts,
    },
    update: { assigneeId: user.id },
  });
  await prisma.ticketRefundDetail.upsert({
    where: { ticketId: item.tid },
    create: {
      ticketId: item.tid,
      platform: "jb-insurance",
      sysOrderId: `SYS-PAY-${i + 1}`,
      endorNo: `DEMO-KS-PAY-${i + 1}`,
      workOrderType: "卡异常-退费失败",
      expectedAmount: (item.cents / 100).toFixed(2),
      holderName: item.holder,
      holderPhone: `1390013900${i + 1}`,
      policyNo: `ZA20261231010${i + 1}`,
      refundTrades: [
        { tradeNo: "1", payNo: `PAY-P${i + 1}`, expectedAmount: (item.cents / 100).toFixed(2) },
      ],
      refundCreateTime: ts,
    },
    update: { holderName: item.holder },
  });
  await prisma.ksCase.upsert({
    where: { ticketId: item.tid },
    create: {
      ticketId: item.tid,
      stage: item.stage,
      entity: "凯森",
      payChannel: "度小满",
      mode: "negotiated",
    },
    update: { stage: item.stage },
  });
  const encrypted = boxed(
    `account/${item.txId}`,
    Buffer.from(
      JSON.stringify({
        name: item.holder,
        account: item.account,
        bank: item.bank,
        branch: item.branch,
      }),
    ),
  ).toString("base64");
  await prisma.ksTransfer.upsert({
    where: { id: item.txId },
    create: {
      id: item.txId,
      ticketId: item.tid,
      batchId: item.batchId,
      method: item.method,
      cents: item.cents,
      masked: `•••• ${item.account.slice(-4)}`,
      encrypted,
      changeReason: item.reason,
      state: item.state,
      paidAt: item.state === "paid" ? now : null,
      resultAt: item.state === "paid" ? now : null,
      creatorId: user.id,
    },
    update: { state: item.state, encrypted, paidAt: item.state === "paid" ? now : null },
  });
}

await prisma.$disconnect();
