import { randomUUID } from "node:crypto";
import {
  KS_AGREED,
  KS_LOST,
  type ksClassify,
  type ksSubmit,
  NO_REFUND_COMPLETION_STATUS_ID,
  type TicketResolveInput,
} from "@insuredesk/shared";
import type { z } from "zod";
import { prisma } from "../db.ts";
import { applyTicketDataScope } from "../services/data-scope.service.ts";
import {
  type Actor,
  active,
  allow,
  auth,
  boxed,
  config,
  enabled,
  includes,
  log,
  type Tx,
  ticketLock,
  validateChannel,
} from "./core.ts";
import { checkReserveReason } from "./reserve-reasons.ts";
import { amountFor, ensure, yuan } from "./rules.ts";
export async function openTicket(tx: Tx, u: Actor, id: string, manager = false) {
  allow(auth(u, "ticket.view") && (manager ? auth(u, "payout.manage") : auth(u, "ticket.process")));
  await ticketLock(tx, id);
  const t = await tx.ticket.findFirst({
    where: { id, source: "jb-insurance", deletedAt: null, ...applyTicketDataScope(u) },
    include: { refundDetail: true, ksCase: true },
  });
  ensure(t?.refundDetail && t.status !== "completed", "请选未结案的退费异常工单");
  if (!manager)
    allow(
      t.assigneeId === u.id ||
        (auth(u, "ticket.view_all") && auth(u, "payout.manage") && t.assigneeId),
    );
  return { ...t, detail: t.refundDetail };
}
export function classify(u: Actor, input: z.output<typeof ksClassify>) {
  return prisma.$transaction(async (tx) => {
    const t = await openTicket(tx, u, input.ticketId, true);
    const c = await active(tx);
    ensure(c.intake, "核实入口已暂停");
    ensure(
      !t.ksCase ||
        (["verify", "other", "collect"].includes(t.ksCase.stage) &&
          !(await tx.ksTransfer.count({ where: { ticketId: t.id } }))),
      "已有打款记录，不能更改主体",
    );
    ensure(!!input.reason, "请记录核实依据");
    ensure(includes(c.codes, input.entity) === input.kaisen, "主体与凯森编码配置不符");
    const data = {
      stage: input.kaisen ? "collect" : "other",
      entity: input.entity,
      mode: input.mode,
      payChannel: input.payChannel,
      confirmedBy: u.id,
      note: input.reason,
    };
    await tx.ksCase.upsert({
      where: { ticketId: t.id },
      create: { ticketId: t.id, ...data },
      update: data,
    });
    await log(tx, u.id, "主体核实", (input.kaisen ? "凯森 · " : "其他主体 · ") + input.reason, {
      ticketId: t.id,
    });
  });
}
export function submit(u: Actor, input: z.output<typeof ksSubmit>) {
  return prisma.$transaction(async (tx) => {
    const t = await openTicket(tx, u, input.ticketId);
    const c = await active(tx),
      k = t.ksCase,
      d = t.detail;
    ensure(k && ["collect", "failed"].includes(k.stage), "已提交或未确认凯森，不能重复发起");
    ensure(c.intake || k.stage === "failed", "新申请已暂停");
    ensure(t.status === "assigned" || t.status === "processing", "请选已分配或处理中的工单");
    ensure(
      d.holderName && d.policyNo && k.payChannel,
      "缺少姓名、保单号或支付通道，请核实上游资料",
    );
    ensure(input.same ? !input.actual : !!input.actual, "请核对申请金额");

    const prior = await tx.ksTransfer.findFirst({
      where: { ticketId: t.id, state: "failed" },
      orderBy: { createdAt: "desc" },
    });
    const n = amountFor(d, input.same ? null : (input.actual ?? ""), input.amountReason);
    ensure(!prior || prior.cents === n, "改用备用金须保持原约定金额");
    const bank = input.method === "bank";
    if (bank) {
      ensure(k.stage === "collect" && !prior, "失败后只能走备用金");
      validateChannel(c, k.entity);
      ensure(
        /^\d{12,19}$/.test(input.account) && input.bank && input.branch,
        "请填写本人完整银行卡号、开户行和开户支行",
      );
    } else {
      ensure(c.reserve, "备用金未启用");
      await checkReserveReason(tx, input.reason);
      ensure(
        input.account.length >= 3 && !/[\s\p{Cc}]/u.test(input.account),
        "请填写微信或支付宝收款账号",
      );
    }
    const id = randomUUID(),
      rec = {
        name: d.holderName,
        account: input.account,
        bank: bank ? input.bank : "",
        branch: bank ? input.branch : "",
      };
    await tx.ksTransfer.create({
      data: {
        id,
        ticketId: t.id,
        method: input.method,
        cents: n,
        masked: "•••• " + input.account.slice(-Math.min(4, Math.floor(input.account.length / 2))),
        encrypted: boxed("account/" + id, Buffer.from(JSON.stringify(rec))).toString("base64"),
        changeReason: bank ? null : input.reason,
        amountReason: input.same ? null : input.amountReason,
        state: "waiting",
        creatorId: u.id,
      },
    });
    await tx.ksCase.update({
      where: { ticketId: t.id },
      data: { stage: bank ? "wait" : "reserve" },
    });
    await log(tx, u.id, bank ? "申请商户号打款" : "申请备用金退款", yuan(n) + " 元", {
      ticketId: t.id,
      transferId: id,
    });
    return { id };
  });
}
export function withdraw(u: Actor, id: string, reason: string) {
  return prisma.$transaction(async (tx) => {
    await active(tx);
    const r = await tx.ksTransfer.findUniqueOrThrow({ where: { id } });
    await openTicket(tx, u, r.ticketId);
    const res = await tx.ksTransfer.updateMany({
      where: { id, batchId: null, state: "waiting" },
      data: { state: "void", resultNote: reason },
    });
    ensure(reason && res.count === 1, "仅未组批且确未付款的待处理记录可撤回，需填写原因");
    const failed = await tx.ksTransfer.count({ where: { ticketId: r.ticketId, state: "failed" } });
    await tx.ksCase.update({
      where: { ticketId: r.ticketId },
      data: { stage: failed ? "failed" : "collect" },
    });
    await log(tx, u.id, "撤回未付款申请", reason, { ticketId: r.ticketId, transferId: id });
  });
}
export async function visit(
  tx: Tx,
  u: Actor,
  ticketId: string,
  result: "received" | "lost" | "dispute" | "unpaidLost",
  note: string,
) {
  const t = await openTicket(tx, u, ticketId);
  if (t.ksCase?.stage !== "paid") await active(tx);
  const paid = t.ksCase?.stage === "paid";
  ensure(
    note &&
      t.ksCase &&
      (paid
        ? result !== "unpaidLost"
        : result === "unpaidLost" && ["collect", "failed"].includes(t.ksCase.stage)),
    "请按付款事实记录联系结果和说明",
  );

  const event = {
    received: "回访 · 到账",
    lost: "回访 · 失联",
    dispute: "回访 · 到账争议",
    unpaidLost: "回访 · 未付失联",
  }[result];
  await log(tx, u.id, event, note, { ticketId });
  const remark = event + " · " + note;
  await tx.ticket.update({
    where: { id: ticketId },
    data: { status: "processing", contactCount: { increment: 1 }, nextContactTime: null },
  });
  await tx.processLog.create({
    data: {
      ticketId,
      operatorId: u.id,
      operatorName: u.name,
      action: "comment",
      internalOnly: true,
      remark,
      at: new Date(),
    },
  });
  if (t.status === "assigned")
    await tx.processLog.create({
      data: {
        ticketId,
        operatorId: u.id,
        operatorName: u.name,
        action: "status_change",
        from: "assigned",
        to: "processing",
        remark: "首次跟进",
        at: new Date(),
      },
    });
}
export async function checkResolution(
  tx: Tx,
  actor: Actor,
  input: TicketResolveInput,
  assignee: string | null,
) {
  const id = input.ticketId,
    choice = input.completionStatusId;
  const k = await tx.ksCase.findUnique({ where: { ticketId: id } });
  if (!k || k.stage === "other") {
    ensure(choice !== KS_LOST && choice !== KS_AGREED, "此结案结果仅用于凯森打款");
    return;
  }
  if (k.stage !== "paid") await active(tx);
  else allow(enabled());
  ensure(!/(?:\d[ -]?){12}/.test(input.remark), "请勿在完结说明中输入银行卡号或证件号");
  allow(
    auth(actor, "ticket.process") &&
      (assignee === actor.id || (auth(actor, "ticket.view_all") && auth(actor, "payout.manage"))),
  );
  const last = await tx.ksTransfer.findFirst({
    where: { ticketId: id, state: { not: "void" } },
    orderBy: { createdAt: "desc" },
    include: { receipt: { select: { transferId: true } } },
  });
  const history = await visitHistory(tx, id, last?.resultAt ?? k.createdAt);
  const recent = history.recent;
  let actual: string | undefined;
  if (choice === NO_REFUND_COMPLETION_STATUS_ID) {
    ensure(
      ["collect", "failed"].includes(k.stage) &&
        (!last || last.state === "failed") &&
        recent === "回访 · 未付失联",
      "只有确认未付款并记录联系不到时才可未退费结案",
    );
  } else {
    ensure(
      k.stage === "paid" && last?.state === "paid" && last.receipt && last.paidAt,
      "尚无已付款事实和对应凭证，不能结案",
    );
    if (choice === KS_LOST) {
      ensure(history.canClose, "未达到多次失联标准或仍有到账争议");
    } else
      ensure(
        choice === KS_AGREED && recent === "回访 · 到账",
        "请先回访确认到账并选择达成一致退费",
      );
    actual = yuan(last.cents);
  }
  await tx.ksCase.update({ where: { ticketId: id }, data: { stage: "closed" } });
  const callback = !!actual && (await config(tx)).callback;
  const detail = !actual
    ? "未退费，不回传"
    : callback
      ? "回传实付 " + actual + " 元"
      : "实付 " + actual + " 元（未开启弘梵回传，暂不回传）";
  await log(tx, actor.id, "人工结案", detail, { ticketId: id });
  return { actual, callback };
}

export async function visitHistory(tx: Tx, ticketId: string, since: Date) {
  const history = await tx.ksLog.findMany({
    where: { ticketId, event: { startsWith: "回访 · " }, createdAt: { gte: since } },
    select: { event: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  const lost =
    history[0]?.event === "回访 · 失联" ? (history[1]?.event === "回访 · 失联" ? 2 : 1) : 0;
  return {
    recent: history[0]?.event,
    lost,
    canClose: lost === 2 && !history.some((v) => v.event === "回访 · 到账争议"),
  };
}
