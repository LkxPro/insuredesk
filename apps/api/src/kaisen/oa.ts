import { type KsConfig, ksResult } from "@insuredesk/shared";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { prisma } from "../db.ts";
import { decide, itemInclude, locked, manage } from "./batches.ts";
import { comments, downloadFile } from "./comments.ts";
import { type Actor, active, allow, auth, log, validateChannel } from "./core.ts";
import { extractProgress, type Instance, recordProgress, syncError } from "./progress.ts";
import { receiptAccess } from "./receipts.ts";
import { applyResult } from "./results.ts";
import { ensure, yuan } from "./rules.ts";
import { type FileMode, paymentFile } from "./sheets.ts";

const e = process.env;
const domain = "https://open.feishu.cn/open-apis";
const fid = z.string().min(1);
const mapping = z.object({
  batch: fid.optional(),
  total: fid.optional(),
  count: fid.optional(),
  statics: z.array(z.object({ id: fid, type: fid, value: z.unknown() })).default([]),
  attachments: fid.optional(),
  reason: fid.optional(),

  items: fid.optional(),
  transfer: fid.optional(),
  work: fid.optional(),
  amount: fid.optional(),
  result: fid.optional(),
  note: fid.optional(),
  proof: fid.optional(),
});
type Fields = z.infer<typeof mapping>;
function fields() {
  try {
    return mapping.parse(JSON.parse(e.KS_OA_FIELDS ?? "{}"));
  } catch {
    return null;
  }
}
function autoApprovers() {
  return new Set(
    e.KS_OA_AUTO_APPROVE_OPEN_IDS?.split(",")
      .map((x) => x.trim())
      .filter(Boolean),
  );
}
export function connected() {
  const f = fields();
  const native = !!(
    e.KS_FEISHU_APP_ID &&
    e.KS_FEISHU_SECRET &&
    e.KS_APPROVAL_CODE &&
    (e.KS_OA_OPEN_ID || e.KS_OA_USER_ID) &&
    f &&
    (f.attachments
      ? f.reason && f.amount
      : f.batch && f.total && f.count && (!f.items || (f.transfer && f.work && f.amount)))
  );
  return {
    native,
    autoApprove: native && autoApprovers().size > 0,
    hook: (e.KS_HOOK_TOKEN?.length ?? 0) >= 32,
    details:
      !!(f?.attachments && e.KS_OA_FILE_HOSTS) ||
      !!(f?.items && f.transfer && f.result && f.amount),
  };
}
function apiError(message: string, response: unknown) {
  const code =
    response && typeof response === "object" && "code" in response ? response.code : null;
  return Number.isSafeInteger(code) && code !== 0 ? message + "（code=" + code + "）" : message;
}
async function request(route: string, token: string, body?: unknown, beforeSend?: () => void) {
  const options: RequestInit = {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    redirect: "error",
    signal: AbortSignal.timeout(12000),
    body: body ? JSON.stringify(body) : undefined,
  };
  beforeSend?.();
  const res = await fetch(domain + route, options);
  const r = (await res.json()) as {
    code: number;
    tenant_access_token?: string;
    data?: Instance & {
      instance_code?: string;
      approval_code?: string;
      uuid?: string;
      status?: string;
      form?: string;
    };
  };
  ensure(res.ok && r?.code === 0, apiError("审批接口返回异常", r));
  return r;
}
async function access() {
  ensure(connected().native, "未配置审批接口");
  const r = await request("/auth/v3/tenant_access_token/internal", "", {
    app_id: e.KS_FEISHU_APP_ID,
    app_secret: e.KS_FEISHU_SECRET,
  });
  ensure(r.tenant_access_token, "获取接口授权失败");
  return r.tenant_access_token;
}
export async function pull(id: string, u: Actor, hash?: string, selected?: string) {
  receiptAccess(u);
  await active(prisma);
  return comments(id, await access(), u, hash, selected);
}
async function upload(id: string, mode: FileMode, actor: Actor | null, token: string) {
  const bytes = await paymentFile(id, mode, actor, true);
  const form = new FormData(),
    name = (mode === "bank" ? "招行批量转模板" : "保单明细") + "-" + id + ".xlsx";
  form.set("type", "attachment");
  form.set("name", name);
  form.set(
    "content",
    new Blob([new Uint8Array(bytes)], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }),
    name,
  );
  const res = await fetch("https://www.feishu.cn/approval/openapi/v2/file/upload", {
    method: "POST",
    headers: { Authorization: "Bearer " + token },
    body: form,
    redirect: "error",
    signal: AbortSignal.timeout(25000),
  });
  const raw = await res.json();
  const out = z
    .object({
      code: z.literal(0),
      data: z.object({ code: fid.optional(), file_code: fid.optional() }),
    })
    .safeParse(raw);
  ensure(res.ok && out.success, apiError("审批附件上传失败", raw));
  const code = out.data.data.code ?? out.data.data.file_code;
  ensure(code?.trim(), "审批附件上传未返回有效文件编号");
  return code;
}
async function submitNative(id: string, actor: Actor | null, beforeSend: () => void) {
  const token = await access();
  const c = await active(prisma);
  ensure(actor || c.autoOA, "自动化配置有变化");
  const b = await prisma.ksBatch.findUniqueOrThrow({
    where: { id },
    include: { transfers: { include: itemInclude } },
  });
  ensure(b.state === "sending", "批次状态已变化");
  for (const r of b.transfers) validateChannel(c, r.case.entity);
  const f = fields();
  ensure(f, "请配置审批字段");
  const text = (id: string, value: string) => ({ id, type: "input", value });
  const form: unknown[] = [...f.statics];
  if (f.attachments) {
    ensure(f.reason && f.amount, "缺少付款控件");
    const codes = [
      await upload(id, "bank", actor, token),
      await upload(id, "policy", actor, token),
    ];
    form.push(
      { id: f.attachments, type: "attachmentV2", value: codes },
      {
        id: f.reason,
        type: "textarea",
        value:
          "凯森线下退费打款（批次 " +
          id +
          "，共 " +
          b.count +
          " 笔，合计 " +
          yuan(b.total) +
          " 元）",
      },
      { id: f.amount, type: "amount", value: Number(yuan(b.total)), currency: "CNY" },
    );
  } else {
    ensure(f.batch && f.total && f.count, "缺少批次控件");
    form.push(
      text(f.batch, id),
      { id: f.total, type: "amount", value: Number(yuan(b.total)) },
      { id: f.count, type: "number", value: b.count },
    );
  }
  if (f.items) {
    const { transfer, work, amount } = f;
    ensure(transfer && work && amount, "请配置审批明细字段");
    form.push({
      id: f.items,
      type: "fieldList",
      value: b.transfers.map((t) => [
        text(transfer, t.id),
        text(work, t.case.ticket.workOrderNumber),
        text(amount, yuan(t.cents)),
      ]),
    });
  }
  const r = await request(
    "/approval/v4/instances",
    token,
    {
      approval_code: e.KS_APPROVAL_CODE,
      ...(e.KS_OA_OPEN_ID ? { open_id: e.KS_OA_OPEN_ID } : { user_id: e.KS_OA_USER_ID }),
      uuid: b.id,
      form: JSON.stringify(form),
    },
    beforeSend,
  );
  ensure(r.data?.instance_code, "审批未返回单号");
  return r.data.instance_code;
}
export async function dispatch(id: string, actor: Actor | null = null) {
  await prisma.$transaction(async (tx) => {
    const c = await active(tx);
    if (actor) allow(manage(actor) && auth(actor, "payout.reveal"));
    ensure((actor || c.autoOA) && connected().native, "自动提单未就绪");
    const b = await locked(tx, id);
    ensure(b.state === "draft", "只能自动提交草稿");

    await tx.ksBatch.update({
      where: { id },
      data: { state: "sending", connector: "feishu", lastError: null },
    });
  });
  let sent = false;
  try {
    const no = await submitNative(id, actor, () => {
      sent = true;
    });
    await prisma.$transaction(async (tx) => {
      const b = await locked(tx, id);
      ensure(b.state === "sending", "已变更");
      await tx.ksBatch.update({
        where: { id },
        data: { state: "submitted", oaNo: no, submittedAt: new Date() },
      });
      await log(tx, actor?.id ?? "scheduler", "发起飞书审批", no, { batchId: id });
    });
    void sync(id).catch(() => console.warn("飞书初始进度读取失败，等待后续同步"));
  } catch (error) {
    // 创建实例请求发出后，即使响应丢失，也可能已在飞书生成单据。
    const reason =
      error instanceof TRPCError && error.code === "PRECONDITION_FAILED"
        ? error.message
        : sent
          ? "审批请求或结果登记失败"
          : "审批授权或附件准备失败";
    const lastError = sent
      ? reason + "，提交状态待核实，请核对原 OA，勿重复发起"
      : reason + "，尚未提交审批，可直接重试";
    const result = await prisma.ksBatch.updateMany({
      where: { id, state: "sending" },
      data: sent
        ? { state: "uncertain", lastError }
        : { state: "draft", connector: null, lastError },
    });
    if (actor) ensure(false, result.count ? lastError : "批次状态已变化，请刷新核实，勿重复提交");
  }
}
const field = z.object({ id: z.string(), value: z.unknown() });
async function imageOf(value: unknown) {
  const url = Array.isArray(value) ? value[0] : value;
  if (typeof url !== "string" || !url) return;
  return (await downloadFile(url, 3145728)).toString("base64");
}
async function syncLines(id: string, form: string, f: Fields) {
  const grid = z
    .array(field)
    .parse(JSON.parse(form))
    .find((a) => a.id === f.items);
  if (!grid) return;
  const rows = z.array(z.array(field)).max(100).parse(grid.value);
  const db = await prisma.ksTransfer.findMany({ where: { batchId: id }, include: itemInclude });
  const tasks = rows.map((row) => {
    const val = (name?: string) => row.find((a) => a.id === name)?.value;
    const r = db.find((r) => r.id === val(f.transfer));
    ensure(r && r.case.ticket.workOrderNumber === val(f.work), "审批明细无法匹配");
    return { r, val };
  });
  ensure(new Set(tasks.map((t) => t.r.id)).size === tasks.length, "审批明细重复");
  let invalid = 0;
  for (const { r, val } of tasks) {
    try {
      const status = val(f.result);
      if (!["batched", "review"].includes(r.state) || !status) continue;
      const outcome = status === "成功" ? "paid" : status === "失败" ? "failed" : "review";
      const image =
        outcome === "paid" ? await imageOf(val(f.proof)).catch(() => undefined) : undefined;
      const result = ksResult.parse({
        batchId: id,
        id: r.id,
        ticketId: r.ticketId,
        amount: String(val(f.amount)),
        outcome,
        note: String(val(f.note) ?? ""),
        image,
      });
      await prisma.$transaction((tx) => applyResult(tx, null, result, "feishu"), {
        timeout: 20000,
      });
    } catch {
      invalid++;
    }
  }
  ensure(!invalid, "部分回单未能入账，请核对金额与凭证归属");
}
async function approvePending(id: string, instance: string, item: Instance, token: string) {
  const allowed = autoApprovers();
  if (!allowed.size) return false;
  const tasks = new Map<string, NonNullable<Instance["task_list"]>[number]>();
  for (const task of item.task_list ?? []) {
    if (
      task.status === "PENDING" &&
      typeof task.id === "string" &&
      task.id.trim() &&
      task.open_id &&
      allowed.has(task.open_id)
    )
      tasks.set(task.id, task);
  }
  if (!tasks.size) return false;
  const event = "自动审批通过";
  const history = await prisma.ksLog.findMany({
    where: { batchId: id, event },
    select: { detail: true },
  });
  let changed = false;
  for (const [taskId, task] of tasks) {
    if (history.some((row) => row.detail?.endsWith(" · " + taskId))) continue;
    if (!(await active(prisma)).autoApprove) break;
    try {
      await request("/approval/v4/tasks/approve?user_id_type=open_id", token, {
        approval_code: e.KS_APPROVAL_CODE,
        instance_code: instance,
        user_id: task.open_id,
        task_id: taskId,
        comment: "凯森打款系统自动审批通过",
      });
    } catch (error) {
      const code = error instanceof TRPCError ? error.message.match(/code=-?\d+/)?.[0] : undefined;
      await log(prisma, "scheduler", "自动审批失败", code ?? "审批接口请求失败", { batchId: id });
      continue;
    }
    changed = true;
    await log(prisma, "scheduler", event, (task.node_name || "审批") + " · " + taskId, {
      batchId: id,
    });
  }
  return changed;
}
const syncing = new Map<string, Promise<void>>();
export function sync(id: string) {
  const existing = syncing.get(id);
  if (existing) return existing;
  const job = refreshProgress(id).finally(() => syncing.delete(id));
  syncing.set(id, job);
  return job;
}
async function refreshProgress(id: string) {
  const c = await active(prisma);
  ensure(connected().native, "审批接口未配置");
  const b = await prisma.ksBatch.findUniqueOrThrow({ where: { id } });
  ensure(b.connector === "feishu" && b.oaNo, "非飞书接口创建的单据");
  const token = await access();
  const instance = b.oaNo;
  async function readInstance() {
    const reply = await request(
      "/approval/v4/instances/" + encodeURIComponent(instance) + "?locale=zh-CN",
      token,
    );
    const item = reply.data;
    ensure(
      item &&
        item.approval_code?.toLowerCase() === e.KS_APPROVAL_CODE?.toLowerCase() &&
        (!item.uuid || item.uuid.toLowerCase() === id.toLowerCase()),
      "审批不匹配",
    );
    return item;
  }
  let item = await readInstance();
  if (
    c.autoApprove &&
    b.state === "submitted" &&
    item.status === "PENDING" &&
    item.uuid?.toLowerCase() === id.toLowerCase() &&
    (!item.instance_code || item.instance_code === instance) &&
    (await approvePending(id, instance, item, token))
  ) {
    item = await readInstance();
  }
  const progress = await extractProgress(item, token);
  if (["REJECTED", "CANCELED"].includes(progress.status)) {
    const r = progress.rejected;
    const verb = progress.status === "REJECTED" ? "驳回" : "撤回";
    const note = (
      (r?.name ? r.name + " " + verb : "飞书已" + verb) + (r?.comment ? "：" + r.comment : "")
    ).slice(0, 240);
    await decide(null, { id, oaNo: b.oaNo, action: "reject", note }, "feishu", progress);
  } else if (progress.status === "APPROVED") {
    await decide(null, { id, oaNo: b.oaNo, action: "approve", note: "" }, "feishu", progress);
    const f = fields();
    if (!c.autoResult || b.state === "finished" || !(await active(prisma)).autoResult) return;
    if (f?.attachments) await comments(id, token, null);
    if (item.form && f?.items && f.result) await syncLines(id, item.form, f);
  } else {
    await prisma.$transaction(async (tx) => {
      await active(tx);
      const current = await locked(tx, id);
      ensure(current.state === "submitted" && current.oaNo === b.oaNo, "审批状态异常");
      await recordProgress(tx, current, progress);
    });
  }
}
export async function runOA(c: KsConfig, now: Date) {
  if (c.paused) return;
  await prisma.ksBatch.updateMany({
    where: { state: "sending", updatedAt: { lt: new Date(now.getTime() - 120000) } },
    data: { state: "uncertain", lastError: "提交超时，请人工核实原 OA" },
  });
  if (!connected().native) return;
  if (c.autoOA) {
    const waiting = await prisma.ksBatch.findMany({
      where: { state: "draft" },
      take: 5,
      orderBy: { createdAt: "asc" },
    });
    for (const b of waiting) await dispatch(b.id);
  }

  const jobs = await prisma.ksBatch.findMany({
    where: {
      connector: "feishu",
      oaNo: { not: null },
      state: { in: c.autoResult ? ["submitted", "approved"] : ["submitted"] },
    },
    orderBy: { lastSync: { sort: "asc", nulls: "first" } },
    take: 10,
  });
  for (const job of jobs) {
    try {
      await sync(job.id);
    } catch {
      await prisma.ksBatch.update({
        where: { id: job.id },
        data: { lastError: syncError, lastSync: now },
      });
    }
  }
}
