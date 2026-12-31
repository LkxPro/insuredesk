import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { prisma } from "../db.ts";
import { locked, manage } from "./batches.ts";
import { type Actor, active, allow, auth, decrypt, log, validateChannel } from "./core.ts";
import { applyResult } from "./results.ts";
import { cents, ensure, yuan } from "./rules.ts";
import { ksBizRef } from "./sheets.ts";

export const pdfLimit = 15 * 1024 * 1024;
export const digest = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
export type Receipt = {
  date: string;
  payerAccount: string;
  payerName: string;
  payeeAccount: string;
  payeeName: string;
  payeeBank: string;
  amount: string;
  summary: string;
  bizRef: string;
  receiptNo: string;
  txFlow: string;
  image: string;
};
type Line = { id: string; ticketId: string; name: string; account: string; cents: number };
export function receiptAccess(u: Actor) {
  allow(manage(u) && auth(u, "payout.proof") && auth(u, "payout.reveal"));
}
function render(input: Buffer, caption?: string) {
  return new Promise<string>((resolve, reject) => {
    const proc = execFile(
      "python3",
      ["-I", fileURLToPath(new URL("./cmb.py", import.meta.url)), ...(caption ? [caption] : [])],
      {
        timeout: caption ? 10000 : 180000,
        maxBuffer: 48 * 1024 * 1024,
        env: { PATH: process.env.PATH, OMP_THREAD_LIMIT: "1", LANG: "C.UTF-8" },
      },
      (err, out) => {
        if (!err) resolve(out);
        else if (err.code === 2)
          reject(new InvalidReceipt("未识别招行出账回单，流水查询表或不完整凭证不可用"));
        else reject(Error("回单解析工具暂不可用，请重试"));
      },
    );
    proc.stdin?.on("error", () => {});
    proc.stdin?.end(input);
  });
}
export class InvalidReceipt extends Error {}
export async function parseReceipts(data: Buffer): Promise<Receipt[]> {
  ensure(
    data.length <= pdfLimit && data.subarray(0, 5).toString() === "%PDF-",
    "请提供 15 MB 内的招行出账回单 PDF",
  );
  return JSON.parse(await render(data));
}

export function matchReceipts(cards: Receipt[], rows: Line[]) {
  const used = new Set<string>();
  const matches = cards.map((card) => ({
    card,
    level: "unmatched" as "unmatched" | "L1" | "L2" | "L4",
    lines: [] as Line[],
  }));
  for (const level of ["L1", "L2", "L4"] as const) {
    const proposals = matches.map(({ card, level: prior }) => {
      if (prior !== "unmatched" || cards.filter((c) => c.receiptNo === card.receiptNo).length !== 1)
        return [];
      const ref = card.bizRef,
        n = cents(card.amount);
      const same = rows.filter(
        (r) => !used.has(r.id) && r.name === card.payeeName && r.account === card.payeeAccount,
      );
      const exact = same.filter((r) => r.cents === n);
      if (level === "L1") {
        const byRef = rows.filter((r) => ksBizRef(r.id) === ref);
        return byRef.length === 1 ? exact.filter((r) => ksBizRef(r.id) === ref) : [];
      }
      if (/^KS[A-F0-9]{24}$/i.test(ref)) return [];
      if (level === "L2") return exact.length === 1 ? exact : [];
      return !exact.length && same.length >= 2 && same.reduce((sum, r) => sum + r.cents, 0) === n
        ? same
        : [];
    });
    const all = proposals.flat();
    proposals.forEach((lines, i) => {
      const m = matches[i];
      if (!m || !lines.length || lines.some((r) => all.filter((t) => t.id === r.id).length !== 1))
        return;
      m.level = level;
      m.lines = lines;
      for (const row of lines) used.add(row.id);
    });
  }
  return { matches, unmatchedTransfers: rows.filter((r) => !used.has(r.id)).map((r) => r.id) };
}
export async function processPdf(
  batchId: string,
  data: Buffer,
  u: Actor | null,
  confirm?: string,
  commentKey?: string,
) {
  const file = digest(data);
  if (u) receiptAccess(u);
  const cfg = await active(prisma);
  if (!u) allow(cfg.autoResult);
  const prior = await prisma.ksLog.findFirst({
    where: { batchId, event: "回单文件已核对", detail: file },
  });
  if (prior && !u) {
    if (commentKey) await log(prisma, "feishu", "审批附件已核对", commentKey, { batchId });
    return null;
  }
  const cards = await parseReceipts(data);
  return prisma.$transaction(
    async (tx) => {
      const b = await locked(tx, batchId);
      ensure(b.state === "approved", "仅允许审批通过的未完成批次");
      const c = await active(tx);
      if (!u) allow(c.autoResult && b.connector === "feishu");
      const items = await tx.ksTransfer.findMany({
        where: { batchId, method: "bank", state: { in: ["batched", "review"] } },
        include: { case: { select: { entity: true } } },
        orderBy: { id: "asc" },
      });
      const rows = items.map((r) => {
        validateChannel(c, r.case.entity);
        const p = decrypt(r);
        return { id: r.id, ticketId: r.ticketId, cents: r.cents, name: p.name, account: p.account };
      });
      const markers = cards.map((card) => digest("cmb:" + card.receiptNo));
      const claimed = await tx.ksLog.findMany({
        where: { event: "招行回单入账", detail: { in: markers } },
        select: { detail: true },
      });
      const available = cards.filter((_, i) => !claimed.some((l) => l.detail === markers[i]));
      const { matches, unmatchedTransfers } = matchReceipts(available, rows);
      const plan = matches.map((m) => ({
        level: m.level,
        ids: m.lines.map((r) => r.id),
        amount: m.card.amount,
      }));
      const hash = digest(JSON.stringify({ batchId, file, plan, unmatchedTransfers }));
      const by = u?.id ?? "feishu";
      if (u && !confirm) {
        await log(tx, by, "预览招行回单", file, { batchId });
        return {
          hash,
          preview: matches.map((m, i) => ({
            ...plan[i],
            key: digest(m.card.receiptNo + m.card.image),
            image: m.card.image,
            lines: m.lines.map((r) => ({ id: r.id, amount: yuan(r.cents) })),
          })),
          unmatchedTransfers,
          skipped: cards.length - available.length,
          written: 0,
        };
      }
      if (u) ensure(confirm === hash, "文件或待付款明细已变化，请重新预览");
      let written = 0,
        manual = 0;
      for (const m of matches) {
        if (!m.lines.length || (!u && m.level === "L4")) {
          manual++;
          continue;
        }
        const key = digest("cmb:" + m.card.receiptNo);
        const [lock] = await tx.$queryRaw<
          { ok: boolean }[]
        >`SELECT pg_try_advisory_xact_lock(hashtextextended(${key},0)) ok`;
        ensure(
          lock?.ok &&
            !(await tx.ksLog.findFirst({ where: { event: "招行回单入账", detail: key } })),
          "回单已使用或正在处理",
        );
        for (const [i, r] of m.lines.entries()) {
          const image =
            i === 0
              ? m.card.image
              : await render(
                  Buffer.from(m.card.image, "base64"),
                  "CMB merged | " + ksBizRef(r.id) + " | CNY " + yuan(r.cents),
                );
          await applyResult(
            tx,
            u,
            {
              batchId,
              id: r.id,
              ticketId: r.ticketId,
              amount: yuan(r.cents),
              outcome: "paid",
              note: "招行回单 " + m.level,
              image,
            },
            u ? "ui" : "feishu",
          );
          await log(tx, by, "招行回单入账", key, {
            batchId,
            ticketId: r.ticketId,
            transferId: r.id,
          });
          written++;
        }
      }
      if (!u || manual === 0) await log(tx, by, "回单文件已核对", file, { batchId });
      if (commentKey) await log(tx, by, "审批附件已核对", commentKey, { batchId });
      const hint =
        manual || unmatchedTransfers.length
          ? "回单需人工核对 " +
            manual +
            " 张，未匹配明细 " +
            unmatchedTransfers.length +
            " 笔，请勿重复付款"
          : null;
      await tx.ksBatch.update({ where: { id: batchId }, data: { lastError: hint } });
      await log(tx, by, "核对招行回单", hint ?? "入账 " + written + " 笔", { batchId });
      return {
        hash,
        preview: [],
        unmatchedTransfers,
        skipped: cards.length - available.length,
        written,
      };
    },
    { timeout: 60000 },
  );
}
