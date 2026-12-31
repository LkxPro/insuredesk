import { createHash } from "node:crypto";
import { type KsResult, ksResult } from "@insuredesk/shared";
import { TRPCError } from "@trpc/server";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { prisma } from "../db.ts";
import { itemInclude, locked, manage } from "./batches.ts";
import { type Actor, active, allow, auth, decrypt, log, validateChannel } from "./core.ts";
import { applyResult, picture } from "./results.ts";
import { cents, ensure, yuan } from "./rules.ts";

const fields = [
  "批次号",
  "打款编号",
  "工单号",
  "退费申请号",
  "保单号",
  "收款人",
  "本人银行卡",
  "开户行",
  "支行",
  "打款金额（元）",
  "打款结果",
  "失败或核实原因",
  "打款时间（北京时间）",
  "付款凭证（浮动图片）",
];
const widths = [40, 40, 18, 34, 29, 16, 25, 19, 27, 18, 15, 32, 26, 32];
function permit(u: Actor) {
  allow(manage(u) && auth(u, "payout.export"));
}
export async function exportBatch(u: Actor, id: string, plain: boolean) {
  permit(u);
  const data = await prisma.$transaction(async (tx) => {
    const c = await active(tx);
    allow(c.manual);
    const batch = await locked(tx, id);
    ensure(batch.state !== "rejected", "驳回批次停止导出");
    if (plain)
      allow(auth(u, "payout.reveal") && ["draft", "submitted", "approved"].includes(batch.state));
    const items = await tx.ksTransfer.findMany({
      where: { batchId: id },
      include: itemInclude,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    const lines = items.map((r) => {
      const ticket = r.case.ticket;
      const reveal = plain && r.state === "batched";
      if (reveal) validateChannel(c, r.case.entity);
      const p = reveal ? decrypt(r) : null;
      return [
        id,
        r.id,
        ticket.workOrderNumber,
        ticket.refundDetail?.endorNo,
        ticket.refundDetail?.policyNo,
        p?.name ?? "已隐藏",
        p?.account ?? r.masked,
        p?.bank ?? "",
        p?.branch ?? "",
        yuan(r.cents),
        "",
        "",
        "",
        "",
      ];
    });
    await log(tx, u.id, plain ? "明文打款导出" : "脱敏结果模板", items.length + " 笔", {
      batchId: id,
    });
    return { lines, total: yuan(batch.total) };
  });
  const book = new ExcelJS.Workbook(),
    sheet = book.addWorksheet("凯森打款", { views: [{ state: "frozen", ySplit: 1, xSplit: 3 }] });
  sheet.columns = fields.map((header, i) => ({ header, width: widths[i] }));
  sheet.getRow(1).height = 25;
  sheet.getRow(1).eachCell((c, i) => {
    c.font = { bold: true, color: { argb: "FFFFFFFF" } };
    c.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: i <= 10 ? "FF213B51" : "FF187162" },
    };
  });
  for (const line of data.lines) {
    const row = sheet.addRow(line);
    row.height = 52;
    row.eachCell({ includeEmpty: true }, (cell) => {
      cell.alignment = { vertical: "middle", wrapText: true };
      cell.numFmt = "@";
    });
    row.getCell(11).dataValidation = {
      type: "list",
      allowBlank: true,
      formulae: ['"成功,失败,待核实"'],
    };
  }
  const guide = book.addWorksheet("填写说明");
  guide.getColumn(1).width = 110;
  for (const line of [
    "本批 " +
      data.lines.length +
      " 笔，合计 " +
      data.total +
      " 元。每行对应一条打款申请，勿调整前十列。",
    "仅填写 K 至 N 列。空结果跳过，成功请在 N 列插入一张浮动 PNG 或 JPEG 图片，左上角对准本行。",
    "时间格式为 2026-12-27 09:30:00。留空取回填时间。失败或待核实必须填原因。",
    "成功未附图将进入待核实。核实后可从批次详情补图或重新上传。严禁多笔共用同一张长图。",
    "分批回填时可移除未办理的整行。请妥善保管文件，禁止将明文账号发往非授权渠道。",
  ])
    guide.addRow([line]);
  return Buffer.from(await book.xlsx.writeBuffer());
}
function readTime(cell: ExcelJS.Cell) {
  const s =
    cell.value instanceof Date
      ? cell.value.toISOString().slice(0, 19)
      : cell.text.trim().replace(" ", "T");
  if (!s) return undefined;
  ensure(/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/.test(s), "打款时间请用 YYYY-MM-DD HH:mm:ss");
  return (s.length === 16 ? s + ":00" : s) + "+08:00";
}
async function parseBook(body: Buffer) {
  ensure(body.length <= 12 * 1024 * 1024, "工作簿不能超过 12 MB，请分批回填");
  const book = new ExcelJS.Workbook();
  try {
    const zip = await JSZip.loadAsync(body);
    const files = Object.values(zip.files);
    if (
      files.length > 360 ||
      files.reduce(
        (s, f) =>
          s +
          ((f as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ??
            0),
        0,
      ) >
        36 * 1024 * 1024
    )
      throw new Error();
    await book.xlsx.load(body as unknown as ArrayBuffer);
  } catch {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "无法读取 Excel，请使用导出的 xlsx，文件解压后不超过 36 MB",
    });
  }
  const sheet = book.getWorksheet("凯森打款");
  ensure(
    sheet && sheet.rowCount <= 101 && fields.every((v, i) => sheet.getCell(1, i + 1).text === v),
    "请使用凯森打款专用模板，最多 100 行，勿修改列头",
  );
  const images = new Map<number, string>();
  for (const img of sheet.getImages()) {
    const row = img.range.tl.nativeRow + 1;
    ensure(
      img.range.tl.nativeCol === 13 && row >= 2 && row <= sheet.rowCount && !images.has(row),
      "凭证须锚定在 N 列对应明细行，每行一张",
    );
    const image = book.getImage(Number(img.imageId));
    ensure(image?.buffer, "请使用浮动图片或在批次详情贴图");
    images.set(row, Buffer.from(image.buffer as unknown as Uint8Array).toString("base64"));
  }
  return { sheet, images };
}
export async function importBatch(u: Actor, batchId: string, body: Buffer, confirm?: string) {
  permit(u);
  const { sheet, images } = await parseBook(body);
  const items = await prisma.ksTransfer.findMany({ where: { batchId }, include: itemInclude });
  const tasks: KsResult[] = [],
    seen = new Set<string>();
  for (let i = 2; i <= sheet.rowCount; i++) {
    const row = sheet.getRow(i),
      read = (j: number) => row.getCell(j).text.trim(),
      v = read(11);
    const fail = (hint: string) => "第 " + i + " 行 · " + hint;
    if (!v && !images.has(i)) continue;
    const outcome =
      v === "成功" ? "paid" : v === "失败" ? "failed" : v === "待核实" ? "review" : null;
    ensure(outcome, fail("打款结果应为成功、失败或待核实"));
    const r = items.find((e) => e.id === read(2)),
      t = r?.case.ticket;
    ensure(
      r &&
        t &&
        batchId === read(1) &&
        t.workOrderNumber === read(3) &&
        t.refundDetail?.endorNo === read(4) &&
        t.refundDetail?.policyNo === read(5) &&
        r.cents === cents(read(10)),
      fail("批次、打款编号、工单、申请、保单或金额不符"),
    );
    ensure(!seen.has(r.id), fail("重复打款编号"));
    seen.add(r.id);
    if (read(7) !== r.masked) {
      const rec = decrypt(r);
      ensure(
        read(7) === rec.account &&
          read(6) === rec.name &&
          read(8) === rec.bank &&
          read(9) === rec.branch,
        fail("收款信息不符"),
      );
    }
    const parsed = ksResult.safeParse({
      id: r.id,
      ticketId: r.ticketId,
      batchId,
      amount: read(10),
      outcome,
      note: read(12),
      paidAt: readTime(row.getCell(13)),
      image: images.get(i),
    });
    ensure(parsed.success, fail("说明或付款时间无效，请勿填写完整卡号或证件号"));
    tasks.push(parsed.data);
  }
  ensure(tasks.length, "没有填写结果的明细行");
  const hash = createHash("sha256").update(body).digest("hex");
  const summary = tasks.map((x) => ({
    id: x.id,
    workOrder: items.find((r) => r.id === x.id)?.case.ticket.workOrderNumber,
    amount: x.amount,
    action:
      x.outcome === "paid"
        ? x.image
          ? "成功 · 有图"
          : "缺图转待核实"
        : x.outcome === "failed"
          ? "失败"
          : "待核实",
    note: x.note,
  }));
  if (!confirm) {
    const c = await active(prisma);
    ensure(c.manual, "文件回填已暂停");
    const batch = await prisma.ksBatch.findUnique({ where: { id: batchId } });
    ensure(batch && ["approved", "finished"].includes(batch.state), "审批通过后才可回填");
    const digests = new Set<string>();
    for (const x of tasks) {
      ensure(x.outcome === "paid" || x.note, "失败或核实必须填写原因");
      if (x.image) {
        const { digest } = picture(x.image);
        ensure(!digests.has(digest) && x.outcome === "paid", "凭证重复或结果与图片冲突");
        digests.add(digest);
      }
    }
    return { hash, summary };
  }
  ensure(hash === confirm, "文件发生变化，请重新预览");
  const applied = await prisma.$transaction(
    async (tx) => {
      let written = 0;
      for (const x of tasks) if ((await applyResult(tx, u, x, "import")) !== "duplicate") written++;
      await log(
        tx,
        u.id,
        "导入财务结果",
        written + " 笔写入，" + (tasks.length - written) + " 笔重复",
        { batchId },
      );
      return written;
    },
    { timeout: 30000 },
  );
  return { summary, applied };
}

export function ksBizRef(id: string) {
  const ref = id.replaceAll("-", "").slice(0, 24).toUpperCase();
  ensure(/^[A-F0-9]{24}$/.test(ref), "打款编号不符合招行参考号规范");
  return "KS" + ref;
}
export function bankName(bank: string, branch: string) {
  const b = bank.trim(),
    s = branch.trim();
  if (!s || b.endsWith(s)) return b;
  if (
    s.startsWith(b) ||
    /^(?:中国)?[^\s]{1,16}银行|^(?:工行|农行|中行|建行|交行|招行|邮储|民生|浦发|中信|兴业|光大|平安|广发|华夏)/.test(
      s,
    )
  )
    return s.replace(/^招行/, "招商银行");
  return b.replace(/^招行$/, "招商银行") + s;
}
export type FileMode = "bank" | "policy";
export async function paymentFile(id: string, mode: FileMode, user: Actor | null, oa = false) {
  if (user) {
    allow(manage(user) && auth(user, "payout.reveal") && (oa || auth(user, "payout.export")));
  }
  const rows = await prisma.$transaction(async (tx) => {
    const c = await active(tx);
    allow(oa ? !!user || c.autoOA : !!user && c.manual);
    const b = await locked(tx, id);
    ensure(
      oa ? b.state === "sending" : ["draft", "submitted", "approved"].includes(b.state),
      "当前批次不能生成付款文件",
    );
    const items = await tx.ksTransfer.findMany({
      where: { batchId: id },
      include: itemInclude,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    ensure(
      items.length === b.count &&
        items.every((r) => r.method === "bank" && r.state === "batched") &&
        items.reduce((n, r) => n + BigInt(r.cents), 0n) === b.total,
      "仅允许整批尚未回填的明细，避免重复打款",
    );
    const refs = items.map((r) => ksBizRef(r.id));
    ensure(new Set(refs).size === refs.length, "业务参考号冲突");
    const values = items.map((r, i) => {
      validateChannel(c, r.case.entity);
      const p = decrypt(r),
        t = r.case.ticket,
        bank = bankName(p.bank, p.branch);
      ensure(
        p.name === t.refundDetail?.holderName && /^\d{12,19}$/.test(p.account) && bank,
        "收款信息不完整或已变化",
      );
      const date = new Intl.DateTimeFormat("zh-CN", {
        dateStyle: "long",
        timeZone: "Asia/Shanghai",
      }).format(r.createdAt);
      return mode === "bank"
        ? [
            refs[i],
            p.account,
            p.name,
            null,
            bank,
            null,
            yuan(r.cents),
            "保单退费",
            null,
            null,
            null,
          ]
        : [
            date,
            t.workOrderNumber,
            t.refundDetail?.policyNo,
            p.name,
            p.account,
            bank,
            yuan(r.cents),
            "",
          ];
    });
    await log(
      tx,
      user?.id ?? "scheduler",
      mode === "bank" ? "生成招行模板" : "生成保单明细",
      oa ? "审批附件" : "明文导出",
      { batchId: id },
    );
    return values;
  });
  const book = new ExcelJS.Workbook();
  if (mode === "bank")
    await book.xlsx.readFile(
      new URL("./templates/cmb-batch-template.xlsx", import.meta.url).pathname,
    );
  else {
    const s = book.addWorksheet("保单明细");
    s.columns = [
      "申请日期",
      "工单号",
      "保单号",
      "收方名称",
      "收方账号",
      "收方开户行",
      "金额",
      "是否付款成功",
    ].map((header, i) => ({ header, width: [18, 24, 30, 16, 26, 38, 14, 18][i] }));
    s.getRow(1).font = { bold: true };
    s.views = [{ state: "frozen", ySplit: 1 }];
  }
  const sheet = book.worksheets[0];
  ensure(sheet, "缺少付款工作表");
  for (const row of rows)
    sheet.addRow(row).eachCell((cell) => {
      cell.numFmt = "@";
    });
  return Buffer.from(await book.xlsx.writeBuffer());
}
