import { createHash } from "node:crypto";
import type { KsResult } from "@insuredesk/shared";
import { prisma } from "../db.ts";
import { locked, manage } from "./batches.ts";
import { type Actor, active, allow, auth, log, type Tx, ticketLock } from "./core.ts";
import { cents, ensure, yuan } from "./rules.ts";
import { loadProofBytes, storeProofBytes } from "./storage.ts";
export function picture(raw: string) {
  const data = Buffer.from(raw.replace(/^data:image\/(?:jpeg|png|webp);base64,/, ""), "base64");
  ensure(data.length >= 32 && data.length <= 3 * 1024 * 1024, "请上传 3 MB 内的清晰凭证图片");
  const mime =
    data.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
      ? "image/png"
      : data.subarray(0, 3).toString("hex") === "ffd8ff"
        ? "image/jpeg"
        : data.subarray(0, 4).toString() === "RIFF" && data.subarray(8, 12).toString() === "WEBP"
          ? "image/webp"
          : null;
  ensure(mime, "凭证仅支持 PNG、JPEG 或 WebP");
  return { data, mime, digest: createHash("sha256").update(data).digest("hex") };
}
export type ResultSource = "ui" | "import" | "hook" | "feishu";
export async function applyResult(tx: Tx, u: Actor | null, x: KsResult, via: ResultSource) {
  const c = await active(tx);
  const b = x.batchId ? await locked(tx, x.batchId) : null;
  await ticketLock(tx, x.ticketId);
  const r = await tx.ksTransfer.findUnique({
    where: { id: x.id },
    include: {
      case: {
        include: {
          ticket: {
            select: { assigneeId: true, status: true, deletedAt: true, workOrderNumber: true },
          },
        },
      },
      receipt: { select: { digest: true } },
    },
  });
  ensure(
    r && r.ticketId === x.ticketId && r.batchId === x.batchId && r.cents === cents(x.amount),
    "打款编号、工单、批次或金额不匹配",
  );
  const t = r.case.ticket;
  if (b) {
    if (!u) allow(c.autoResult && ["hook", "feishu"].includes(via));
    else if (via === "import") allow(c.manual && manage(u) && auth(u, "payout.export"));
    else allow(manage(u));
    ensure(
      ["approved", "finished"].includes(b.state),
      "请先确认 OA 通过，审批通过后再按实际付款结果回填",
    );
    ensure(r.method === "bank", "非银行卡记录");
  } else
    allow(
      c.reserve &&
        u &&
        auth(u, "ticket.process") &&
        auth(u, "ticket.view") &&
        t.assigneeId === u.id &&
        r.method !== "bank",
    );
  const proof = x.image ? picture(x.image) : null;
  const state = x.outcome === "paid" && !proof ? "review" : x.outcome;
  if (["paid", "failed"].includes(r.state)) {
    ensure(
      r.state === state &&
        (state === "paid" ? r.receipt?.digest === proof?.digest : r.resultNote === x.note),
      "已有不同的最终结果，禁止覆盖",
    );
    return "duplicate";
  }
  ensure(
    !t.deletedAt &&
      t.status !== "completed" &&
      (!b || b.state === "approved") &&
      ["waiting", "batched", "review"].includes(r.state),
    "当前记录不可回填",
  );
  ensure(b ? r.state !== "waiting" : r.state !== "batched", "记录状态异常");
  if (state === "failed") ensure(!!x.note, "打款失败必须注明原因");
  if (state === "review" && r.state === "review") return "duplicate";
  if (r.state === "review" && state === "failed")
    ensure(u && x.note.length >= 2, "原结果待核实，需人工确认确未付款后再判失败");
  if (x.outcome === "review") ensure(!!x.note, "请填写待核实原因");
  if (proof && state !== "paid") ensure(false, "请只给成功记录上传付款截图");
  const now = new Date(),
    paidAt = x.paidAt ? new Date(x.paidAt) : now;
  if (state === "paid")
    ensure(
      paidAt.getTime() <= now.getTime() + 60000 &&
        paidAt.getTime() >= r.createdAt.getTime() - 60000,
      "打款时间须在申请之后且不能晚于当前时间",
    );
  const by = u?.id ?? via;
  if (proof) {
    ensure(
      !(await tx.ksProof.findUnique({
        where: { digest: proof.digest },
        select: { transferId: true },
      })),
      "该凭证已用于其他记录，请逐笔上传",
    );
    await tx.ksProof.create({
      data: {
        transferId: r.id,
        createdAt: now,
        bytes: await storeProofBytes(
          { id: r.id, batchId: r.batchId, digest: proof.digest, createdAt: now },
          proof.data,
        ),
        actor: by,
        digest: proof.digest,
        mime: proof.mime,
      },
    });
  }
  const resultNote = state === "review" && x.outcome === "paid" ? "报成功但缺少本笔凭证" : x.note;
  await tx.ksTransfer.update({
    where: { id: r.id },
    data: {
      state,
      resultBy: by,
      resultNote,
      resultAt: now,
      paidAt: state === "paid" ? paidAt : null,
    },
  });
  const stage = state === "paid" ? "paid" : state === "failed" ? "failed" : "review";
  await tx.ksCase.update({ where: { ticketId: r.ticketId }, data: { stage } });
  await tx.ticket.update({ where: { id: r.ticketId }, data: { updatedAt: now } });
  const event =
    stage === "paid" ? "已打款待回访" : stage === "failed" ? "打款失败需线下退款" : "打款待核实";
  if ((state === "failed" || (state === "review" && !b)) && t.assigneeId)
    await tx.appNotification.create({
      data: {
        type: "ops_alert",
        targetUserId: t.assigneeId,
        ticketId: r.ticketId,
        workOrderNumber: t.workOrderNumber,
        title: event,
        content: t.workOrderNumber + " 请核实处理，勿重复付款",
        createdAt: now,
      },
    });
  await log(tx, by, event, via + " · " + yuan(r.cents) + " 元 " + resultNote, {
    ticketId: r.ticketId,
    transferId: r.id,
    batchId: r.batchId,
  });
  if (
    b &&
    !(await tx.ksTransfer.count({ where: { batchId: b.id, state: { in: ["batched", "review"] } } }))
  )
    await tx.ksBatch.update({ where: { id: b.id }, data: { state: "finished" } });
  return state;
}

const recipientCase = { select: { ticket: { select: { assigneeId: true } } } } as const;
function canCheck(u: Actor, assigneeId: string | null) {
  return manage(u) || (auth(u, "ticket.view") && auth(u, "ticket.process") && assigneeId === u.id);
}
export async function readProof(u: Actor, id: string) {
  allow(auth(u, "payout.proof"));
  return prisma.$transaction(
    async (tx) => {
      const row = await tx.ksTransfer.findUnique({
        where: { id },
        select: { case: recipientCase, batchId: true, ticketId: true },
      });
      allow(row && canCheck(u, row.case.ticket.assigneeId));
      const ref = { ticketId: row.ticketId, batchId: row.batchId, transferId: id };
      const image = await tx.ksProof.findUnique({ where: { transferId: id } });
      ensure(image, "该记录没有付款凭证");
      await log(tx, u.id, "查看凭证", "", ref);
      return {
        image: await loadProofBytes(
          { id, batchId: row.batchId, digest: image.digest, createdAt: image.createdAt },
          image.bytes,
        ),
        mime: image.mime,
      };
    },
    { timeout: 20000 },
  );
}
