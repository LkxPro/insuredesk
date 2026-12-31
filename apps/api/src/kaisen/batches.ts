import type { KsOverview, ksDecision } from "@insuredesk/shared";
import type { z } from "zod";
import { prisma } from "../db.ts";
import type { KsBatch, Prisma } from "../generated/prisma/client.ts";
import {
  type Actor,
  active,
  allow,
  auth,
  config,
  decrypt,
  log,
  type Tx,
  validateChannel,
} from "./core.ts";
import { latestProgress, type Progress, progressEvent, recordProgress } from "./progress.ts";
import { ensure, yuan } from "./rules.ts";
export const manage = (u: Actor) =>
  auth(u, "payout.manage") && auth(u, "ticket.view_all") && auth(u, "ticket.view");

export const batchSummary = (b: KsBatch) => ({ ...b, total: yuan(b.total) });
export async function locked(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM ks_batches WHERE id=${id} FOR UPDATE`;
  const b = await tx.ksBatch.findUnique({ where: { id } });
  ensure(b, "批次不存在");
  return b;
}
const cooldown = 5 * 60000;
async function cooling(tx: Tx, now: Date) {
  return (
    await tx.ksLog.findMany({
      where: { event: "解散批次", createdAt: { gt: new Date(now.getTime() - cooldown) } },
      orderBy: { createdAt: "desc" },
      select: { transferId: true, createdAt: true },
    })
  ).flatMap((l) =>
    l.transferId ? [{ id: l.transferId, until: l.createdAt.getTime() + cooldown }] : [],
  );
}
function queue(authorized: string[]) {
  return {
    state: "waiting",
    method: "bank",
    batchId: null,
    case: {
      stage: "wait",
      entity: { in: authorized, mode: "insensitive" as const },
      ticket: { status: { in: ["assigned", "processing"] }, deletedAt: null },
    },
  };
}
async function queueLock(tx: Tx) {
  const [slot] = await tx.$queryRaw<
    { held: boolean }[]
  >`SELECT pg_try_advisory_xact_lock(112730051) held`;
  ensure(slot?.held, "正在组批，请稍后刷新");
}
export function makeBatch(actor: Actor | null, now = new Date()) {
  return prisma.$transaction(async (tx) => {
    await queueLock(tx);
    const c = await active(tx);
    if (actor) allow(manage(actor) && c.manual);
    else if (!c.autoBatch) return null;
    const candidates = await tx.ksTransfer.findMany({
      where: {
        ...queue(c.authorized),
        ...(!actor && { id: { notIn: (await cooling(tx, now)).map((x) => x.id) } }),
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: c.batchSize,
      include: { case: { select: { entity: true } } },
    });
    const first = candidates[0];
    if (!first) return null;
    if (
      !actor &&
      candidates.length < c.batchSize &&
      now.getTime() - first.createdAt.getTime() < c.waitMinutes * 60000
    )
      return null;
    for (const r of candidates) validateChannel(c, r.case.entity);

    const by = actor?.id ?? "scheduler";
    const b = await tx.ksBatch.create({
      data: {
        count: candidates.length,
        total: candidates.reduce((s, r) => s + BigInt(r.cents), 0n),
        state: "draft",
        createdBy: by,
      },
    });
    const claim = await tx.ksTransfer.updateMany({
      where: { id: { in: candidates.map((r) => r.id) }, state: "waiting", batchId: null },
      data: { state: "batched", batchId: b.id },
    });
    ensure(claim.count === b.count, "明细发生变化，请重新组批");
    await log(tx, by, "生成批次", b.count + " 笔 · " + yuan(b.total) + " 元", { batchId: b.id });
    return b.id;
  });
}
export function dissolve(u: Actor, id: string, note: string) {
  return prisma.$transaction(async (tx) => {
    const c = await active(tx);
    allow(c.manual && manage(u));
    await queueLock(tx);
    const b = await locked(tx, id);
    ensure(
      note && b.state === "draft" && !b.oaNo && !b.submittedAt && !b.connector,
      "仅可解散未提报草稿，请填写原因",
    );
    const rows = await tx.ksTransfer.findMany({
      where: {
        batchId: id,
        state: "batched",
        paidAt: null,
        resultAt: null,
        receipt: null,
        case: { stage: "wait" },
      },
      select: { id: true, ticketId: true },
    });
    ensure(rows.length === b.count, "明细已变化，不能解散");
    const released = await tx.ksTransfer.updateMany({
      where: { batchId: id, state: "batched" },
      data: { batchId: null, state: "waiting" },
    });
    ensure(released.count === b.count, "批次明细不符");
    await tx.ksBatch.update({ where: { id }, data: { state: "rejected", connector: "dissolved" } });
    await tx.ksLog.createMany({
      data: rows.map((r) => ({
        ticketId: r.ticketId,
        batchId: id,
        transferId: r.id,
        actor: u.id,
        event: "解散批次",
        detail: note,
      })),
    });
  });
}
export async function decide(
  u: Actor | null,
  x: z.output<typeof ksDecision>,
  source = "接口",
  progress?: Progress,
) {
  return prisma.$transaction(async (tx) => {
    const c = await active(tx);
    if (u) allow(c.manual && manage(u));
    else ensure(c.autoResult || source === "feishu", "自动回传已关闭");
    const b = await locked(tx, x.id);
    if (b.connector === "feishu" && c.autoOA && b.state !== "uncertain")
      ensure(!u && source === "feishu", "自动审批同步中，需切换人工后再登记");
    const state = ({ submit: "submitted", approve: "approved", reject: "rejected" } as const)[
      x.action
    ];
    ensure(!b.oaNo || x.oaNo === b.oaNo, "OA 单号不匹配");
    if (progress) await recordProgress(tx, b, progress);
    if (
      b.oaNo === x.oaNo &&
      (state === b.state || (state === "approved" && b.state === "finished"))
    )
      return;
    if (x.action === "submit") {
      ensure(u && ["draft", "uncertain"].includes(b.state), "请先核实原审批，禁止重复提单");
    } else {
      ensure(b.state === "submitted" && b.oaNo === x.oaNo, "该批次当前不能确认或驳回");
    }
    if (x.action === "reject") {
      ensure(x.note, "请填驳回说明");
      const rs = await tx.ksTransfer.findMany({ where: { batchId: b.id } });
      for (const r of rs) {
        ensure(r.state === "batched", "已存在付款结果，不能整批驳回");
        await tx.ksTransfer.update({
          where: { id: r.id },
          data: {
            state: "void",
            resultNote: x.note,
            resultAt: new Date(),
            resultBy: u?.id ?? source,
          },
        });
        await tx.ksCase.update({ where: { ticketId: r.ticketId }, data: { stage: "collect" } });
        await log(tx, u?.id ?? source, "审批驳回", x.note, {
          batchId: b.id,
          ticketId: r.ticketId,
          transferId: r.id,
        });
      }
    }
    await tx.ksBatch.update({
      where: { id: b.id },
      data: {
        state,
        oaNo: x.oaNo,
        lastError: null,
        ...(x.action === "submit" ? { connector: "manual", submittedAt: new Date() } : {}),
      },
    });
    await log(
      tx,
      u?.id ?? source,
      { submit: "登记 OA", approve: "审批通过", reject: "审批驳回" }[x.action],
      x.note || x.oaNo,
      { batchId: b.id },
    );
  });
}
export function sumSummary(
  batch: { _count: number; _sum: { count: number | null; total: bigint | null } },
  groups: { method: string; state: string; _count: number; _sum: { cents: number | null } }[],
) {
  const summary = {
    batchCount: batch._count,
    batchTransferCount: batch._sum.count ?? 0,
    batchTotalCents: Number(batch._sum.total ?? 0n),
    paidCents: 0,
    paidCount: 0,
    bankPaidCents: 0,
    bankPaidCount: 0,
    reservePaidCents: 0,
    reservePaidCount: 0,
    pendingCents: 0,
    pendingCount: 0,
    issueCents: 0,
    issueCount: 0,
  };
  const bankSummary = {
    totalCount: 0,
    totalCents: 0,
    paidCount: 0,
    paidCents: 0,
    waitingCount: 0,
    waitingCents: 0,
    batchedCount: 0,
    batchedCents: 0,
    issueCount: 0,
    issueCents: 0,
  };
  const reserveSummary = {
    totalCount: 0,
    totalCents: 0,
    paidCount: 0,
    paidCents: 0,
    waitingCount: 0,
    waitingCents: 0,
    issueCount: 0,
    issueCents: 0,
    wechatCount: 0,
    wechatCents: 0,
    wechatPaidCount: 0,
    wechatPaidCents: 0,
    alipayCount: 0,
    alipayCents: 0,
    alipayPaidCount: 0,
    alipayPaidCents: 0,
  };
  for (const g of groups) {
    if (!["paid", "waiting", "batched", "review", "failed"].includes(g.state)) continue;
    if (g.method === "bank") {
      const status =
        g.state === "paid" || g.state === "batched" || g.state === "waiting" ? g.state : "issue";
      for (const bucket of ["total", status] as const) {
        bankSummary[`${bucket}Count`] += g._count;
        bankSummary[`${bucket}Cents`] += g._sum.cents ?? 0;
      }
    }
    if (g.method === "wechat" || g.method === "alipay") {
      const status =
        g.state === "paid"
          ? "paid"
          : ["waiting", "batched"].includes(g.state)
            ? "waiting"
            : "issue";
      for (const bucket of ["total", status, g.method] as const) {
        reserveSummary[`${bucket}Count`] += g._count;
        reserveSummary[`${bucket}Cents`] += g._sum.cents ?? 0;
      }
      if (status === "paid") {
        reserveSummary[`${g.method}PaidCount`] += g._count;
        reserveSummary[`${g.method}PaidCents`] += g._sum.cents ?? 0;
      }
    }
    const key =
      g.state === "paid"
        ? g.method === "bank"
          ? "bankPaid"
          : "reservePaid"
        : ["waiting", "batched"].includes(g.state)
          ? "pending"
          : "issue";
    summary[`${key}Count`] += g._count;
    summary[`${key}Cents`] += g._sum.cents ?? 0;
  }
  summary.paidCents = summary.bankPaidCents + summary.reservePaidCents;
  summary.paidCount = summary.bankPaidCount + summary.reservePaidCount;
  ensure(
    [
      ...Object.values(summary),
      ...Object.values(bankSummary),
      ...Object.values(reserveSummary),
    ].every(Number.isSafeInteger),
    "汇总金额超出安全范围，请缩小统计区间",
  );
  return { summary, reserveSummary, bankSummary };
}
function keyword(value: string) {
  return { contains: value, mode: "insensitive" as const };
}
function batchMatch(value: string) {
  const term = keyword(value);
  return [{ id: term }, { oaNo: term }];
}
function transferMatch(
  value: string,
  scope: "global" | "bank" | "reserve",
): Prisma.KsTransferWhereInput {
  const term = keyword(value);
  const OR: Prisma.KsTransferWhereInput[] = [
    { id: term },
    { masked: term },
    {
      case: {
        ticket: {
          OR: [
            { workOrderNumber: term },
            {
              refundDetail: {
                is: { OR: [{ policyNo: term }, { endorNo: term }, { holderName: term }] },
              },
            },
          ],
        },
      },
    },
  ];
  if (scope !== "global") OR.push({ resultNote: term }, { amountReason: term });
  if (scope === "reserve") OR.push({ changeReason: term });
  else OR.push({ batch: { is: { OR: batchMatch(value) } } });
  return { OR };
}
export async function overview(
  u: Actor,
  {
    page,
    pageSize,
    pendingPage,
    pendingPageSize,
    bankPage,
    bankPageSize,
    bankState,
    bankQ,
    reserveQ,
    q,
    from,
    to,
    reservePage,
    reservePageSize,
    reserveMethod,
  }: KsOverview,
) {
  allow(manage(u));
  const c = await config(prisma);
  const eligible = queue(c.authorized);
  const midnight = (day: string) => Date.parse(day + "T00:00:00+08:00");
  const range = {
    ...(from && { gte: new Date(midnight(from)) }),
    ...(to && { lt: new Date(midnight(to) + 86400000) }),
  };
  const work = transferMatch(q, "global");
  const where: Prisma.KsBatchWhereInput = {
    ...(q && { OR: [...batchMatch(q), { transfers: { some: work } }] }),
    ...((from || to) && { createdAt: range }),
  };
  const details: Prisma.KsTransferWhereInput = {
    state: { in: ["paid", "waiting", "batched", "review", "failed"] },
    ...(q && work),
    ...((from || to) && {
      AND: [
        {
          OR: [
            { state: { not: "paid" }, createdAt: range },
            { state: "paid", paidAt: range },
            { state: "paid", paidAt: null, resultAt: range },
            { state: "paid", paidAt: null, resultAt: null, createdAt: range },
          ],
        },
      ],
    }),
  };
  const reserveWhere: Prisma.KsTransferWhereInput = {
    AND: reserveQ ? [details, transferMatch(reserveQ, "reserve")] : [details],
    method: reserveMethod || { in: ["wechat", "alipay"] },
  };
  const bankWhere: Prisma.KsTransferWhereInput = {
    AND: bankQ ? [details, transferMatch(bankQ, "bank")] : [details],
    method: "bank",
    ...(bankState && {
      state: {
        in:
          bankState === "paid"
            ? ["paid"]
            : bankState === "pending"
              ? ["waiting", "batched"]
              : ["failed", "review"],
      },
    }),
  };
  const latest = [
    { createdAt: "desc" },
    { id: "desc" },
  ] satisfies Prisma.KsTransferOrderByWithRelationInput[];
  const oldest = [
    { createdAt: "asc" },
    { id: "asc" },
  ] satisfies Prisma.KsTransferOrderByWithRelationInput[];
  const columns = {
    id: true,
    ticketId: true,
    encrypted: true,
    cents: true,
    createdAt: true,
    case: {
      select: {
        ticket: {
          select: {
            id: true,
            workOrderNumber: true,
            refundDetail: { select: { policyNo: true } },
          },
        },
      },
    },
  } as const;
  const detailColumns = {
    ...columns,
    method: true,
    state: true,
    amountReason: true,
    resultNote: true,
    paidAt: true,
    resultAt: true,
    receipt: { select: { transferId: true } },
  } as const;
  const [
    batches,
    count,
    totals,
    groups,
    reserveRows,
    bankRows,
    reserveCount,
    bankCount,
    waiting,
    pendingCount,
    head,
    held,
  ] = await prisma.$transaction(
    async (tx) => {
      const held = await cooling(tx, new Date());
      return [
        await tx.ksBatch.findMany({
          where,
          orderBy: latest,
          take: pageSize,
          skip: (page - 1) * pageSize,
          include: { transfers: { select: { state: true } } },
        }),
        await tx.ksBatch.count({ where }),
        await tx.ksBatch.aggregate({
          where: { ...where, state: { not: "rejected" } },
          _count: true,
          _sum: { count: true, total: true },
        }),
        await tx.ksTransfer.groupBy({
          by: ["state", "method"],
          where: details,
          _count: true,
          _sum: { cents: true },
        }),
        await tx.ksTransfer.findMany({
          where: reserveWhere,
          orderBy: latest,
          take: reservePageSize,
          skip: (reservePage - 1) * reservePageSize,
          select: { ...detailColumns, changeReason: true },
        }),
        await tx.ksTransfer.findMany({
          where: bankWhere,
          orderBy: latest,
          take: bankPageSize,
          skip: (bankPage - 1) * bankPageSize,
          select: { ...detailColumns, batchId: true, batch: { select: { oaNo: true } } },
        }),
        await tx.ksTransfer.count({ where: reserveWhere }),
        await tx.ksTransfer.count({ where: bankWhere }),
        await tx.ksTransfer.findMany({
          where: eligible,
          orderBy: oldest,
          take: pendingPageSize,
          skip: (pendingPage - 1) * pendingPageSize,
          select: columns,
        }),
        await tx.ksTransfer.count({ where: eligible }),
        // Beyond this prefix at least batchSize earlier rows are free of cooldown.
        await tx.ksTransfer.findMany({
          where: eligible,
          orderBy: oldest,
          take: c.batchSize + held.length,
          select: { id: true, cents: true, createdAt: true },
        }),
        held,
      ] as const;
    },
    { isolationLevel: "RepeatableRead" },
  );
  const progress = await latestProgress(
    prisma,
    batches.filter((b) => b.connector === "feishu").map((b) => b.id),
  );
  const preview = head.slice(0, c.batchSize);
  const pendingGroupPreview = {
    count: preview.length,
    cents: preview.reduce((n, r) => n + r.cents, 0),
  };
  ensure(Number.isSafeInteger(pendingGroupPreview.cents), "组批金额超出安全范围");
  const heldUntil = new Map<string, number>();
  for (const h of held) if (!heldUntil.has(h.id)) heldUntil.set(h.id, h.until);
  const times = head.map((r) => ({
    at: r.createdAt.getTime() + c.waitMinutes * 60000,
    free: heldUntil.get(r.id) ?? 0,
  }));
  const next =
    times.length && c.autoBatch && !c.paused
      ? Math.max(
          Date.now(),
          Math.min(
            times.reduce((min, t) => Math.min(min, Math.max(t.at, t.free)), Infinity),
            times.map((t) => t.free).sort((a, b) => a - b)[c.batchSize - 1] ?? Infinity,
          ),
        )
      : null;
  const { summary, reserveSummary, bankSummary } = sumSummary(totals, groups);
  function recipient(
    ticket: (typeof waiting)[number]["case"]["ticket"],
    row: { id: string; encrypted: string },
  ) {
    const { name, account, bank, branch } = decrypt(row);
    return {
      workOrderNumber: ticket.workOrderNumber,
      policyNo: ticket.refundDetail?.policyNo ?? null,
      holderName: name,
      account,
      bank,
      branch,
    };
  }
  return {
    next,
    summary,
    reserveSummary,
    reserveCount,
    reserves: reserveRows.map(({ case: { ticket }, receipt, encrypted, ...row }) => ({
      ...row,
      ...recipient(ticket, { id: row.id, encrypted }),
      hasProof: !!receipt,
    })),
    bankCount,
    bankSummary,
    banks: bankRows.map(({ case: { ticket }, receipt, batch, encrypted, ...row }) => ({
      ...row,
      ...recipient(ticket, { id: row.id, encrypted }),
      hasProof: !!receipt,
      oaNo: batch?.oaNo ?? null,
    })),
    pendingGroupPreview,
    pendingCount,
    batches: batches.map((b) => ({
      ...batchSummary(b),
      oaProgress: progress.get(b.id) ?? null,
      transfers: b.transfers,
    })),
    pending: waiting.map(({ case: { ticket }, encrypted, ...row }) => ({
      ...row,
      ...recipient(ticket, { id: row.id, encrypted }),
      case: { ticket: { id: ticket.id, workOrderNumber: ticket.workOrderNumber } },
    })),
    count,

    config: c,
  };
}
export const itemInclude = {
  case: {
    include: {
      ticket: {
        select: {
          workOrderNumber: true,
          refundDetail: { select: { holderName: true, policyNo: true, endorNo: true } },
        },
      },
    },
  },
  receipt: { select: { transferId: true } },
} as const;
export async function batchDetail(u: Actor, id: string) {
  const b = await prisma.ksBatch.findUnique({ where: { id } });
  allow(b && manage(u));
  const rows = await prisma.ksTransfer.findMany({
    where: { batchId: id },
    include: itemInclude,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const oaProgress = (await latestProgress(prisma, [id])).get(id) ?? null;
  const logs = await prisma.ksLog.findMany({
    where: { batchId: id, event: { not: progressEvent } },
    orderBy: { createdAt: "desc" },
    take: 120,
  });
  return {
    batch: { ...batchSummary(b), oaProgress },
    logs,
    items: rows.map((r) => {
      const { name, account, bank, branch } = decrypt(r);
      return {
        id: r.id,
        ticketId: r.ticketId,
        workOrder: r.case.ticket.workOrderNumber,
        endorNo: r.case.ticket.refundDetail?.endorNo,
        policy: r.case.ticket.refundDetail?.policyNo,
        holder: name,
        account,
        bank,
        branch,
        amount: yuan(r.cents),

        state: r.state,
        note: r.resultNote,
        receipt: !!r.receipt,
        paidAt: r.paidAt,
      };
    }),
  };
}
