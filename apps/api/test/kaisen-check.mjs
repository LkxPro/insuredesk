import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  KS_AGREED,
  KS_GRANTS,
  KS_LOST,
  ksConfigSchema,
  NO_REFUND_COMPLETION_STATUS_ID as UNPAID,
} from "@insuredesk/shared";
import ExcelJS from "exceljs";
import { prisma } from "../src/db.ts";
import { parseEnv } from "../src/env.ts";
import { makeBatch } from "../src/kaisen/batches.ts";
import { boxed, installStatuses } from "../src/kaisen/core.ts";
import { dispatch, runOA, sync } from "../src/kaisen/oa.ts";
import { tick } from "../src/kaisen/scheduler.ts";
import { appRouter } from "../src/routers/index.ts";
import { buildServer } from "../src/server.ts";
import { effectivePermissions } from "../src/services/auth.service.ts";

assert.equal(new URL(process.env.DATABASE_URL).hostname, "ks-qa-db");
assert.equal(process.env.NODE_ENV, "test");
const app = buildServer(parseEnv());
const run = randomUUID().slice(0, 8);
const mockCard = "0000000000001234";
await installStatuses(prisma);
const user = await prisma.user.findFirstOrThrow({
  where: { role: { system: true } },
  include: { role: true },
});
const actor = {
  ...user,
  roleName: user.role.name,
  permissions: effectivePermissions(user.role),
  isExternal: false,
};
const caller = (u) => appRouter.createCaller({ user: u, traceId: "test", sessionToken: null });
const admin = caller(actor);
const basic = caller({ ...actor, permissions: ["ticket.process", "ticket.view"] });
const co = caller({ ...actor, id: "different", permissions: ["ticket.process", "ticket.view"] });
const login = await app.inject({
  method: "POST",
  url: "/api/auth/login",
  payload: { username: "admin", password: "password123" },
});
const cookie = login.cookies[0].name + "=" + login.cookies[0].value;
const post = async (name, payload, expected = 200, headers = { cookie }) => {
  const res = await app.inject({ method: "POST", url: "/api/kaisen/" + name, headers, payload });
  assert.equal(
    res.statusCode,
    expected,
    name + " " + (res.statusCode === 200 ? "unexpected success" : res.body.slice(0, 200)),
  );

  return res.headers["content-type"]?.includes("spreadsheet") ? res.rawPayload : res.json();
};
const push = async (i, extra = {}) => {
  const payload = {
    merchantCode: "KAISEN",
    paymentChannel: "银行",
    refundType: "negotiated",
    sysOrderId: "TEST-" + run,
    endorNo: run + "-" + i,
    workOrderType: "卡异常-退费失败",
    expectedAmount: "288.00",
    refundTrade: [
      { tradeNo: "1", payNo: "mock1", expectedAmount: "144" },
      { tradeNo: "2", payNo: "mock2", expectedAmount: "144" },
    ],
    refundCreateTime: "2026-12-20 10:00:00",
    policyNo: "SIM-" + run,
    holderName: "模拟测试",
    ...extra,
  };
  const send = () =>
    app.inject({
      method: "POST",
      url: "/api/integrations/jb-insurance/work-orders",
      payload,
      headers: { authorization: "Bearer " + process.env.JB_INSURANCE_PUSH_TOKEN },
    });
  const res = (await send()).json();
  assert.equal(res.code, "0000", JSON.stringify(res));
  assert.equal((await send()).json().data.workOrderNumber, res.data.workOrderNumber);
  const t = (await admin.ticket.list({ search: res.data.workOrderNumber })).items[0];
  assert(t);
  await admin.ticket.assign({ ticketId: t.id, assigneeId: user.id });
  if (i !== 1) await basic.ticket.addComment({ ticketId: t.id, remark: "已核实本次期次" });
  return t.id;
};
let cfg = ksConfigSchema.parse({
  autoOA: false,
  autoApprove: false,
  callback: true,
  authorized: ["KAISEN"],

  manual: true,
  autoResult: true,
  batchSize: 2,
});
const set = async (patch) => {
  cfg = await admin.kaisen.configure({ ...cfg, ...patch });
};
const bank = (id) => ({
  ticketId: id,
  method: "bank",

  account: mockCard,
  bank: "测试行",
  branch: "测试支行",

  same: true,
  checked: true,
});
const reserve = (id) => ({
  ticketId: id,
  same: true,
  checked: true,
  method: "wechat",
  account: "mock-" + run,
  reason: "客户不愿提供银行卡信息",
});
const close = (id, choice) =>
  basic.ticket.resolve({ ticketId: id, completionStatusId: choice, remark: "测试结案" });
const visit = (id, result) => basic.kaisen.visit({ id, result, note: "QA 已核实" });
const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const img = (n) => Buffer.concat([pixel, Buffer.from(run + n)]).toString("base64");
const rejected = async (fn) => assert.rejects(fn);
const hook = (payload, code = 200) =>
  post("automation", payload, code, { authorization: "Bearer " + process.env.KS_HOOK_TOKEN });
try {
  await admin.role.setSystemCallLoss({
    enabled: false,
    grants: KS_GRANTS.filter((p) => p !== "payout.finance"),
  });
  const defaults = (await admin.kaisen.settings()).config;
  for (const key of [
    "callback",
    "intake",
    "reserve",
    "autoOA",
    "autoApprove",
    "autoResult",
    "autoBatch",
  ])
    assert.equal(defaults[key], true);
  assert.deepEqual(defaults.authorized, ["KAISEN", "凯森"]);
  await runOA(defaults, new Date());
  const legacy = {
    simulate: true,
    partial: true,
    finance: false,
    financeId: "old",
    lostCount: 9,
    lostGap: 60,
  };
  await prisma.ksSettings.upsert({
    where: { id: 1 },
    create: { id: 1, actor: user.id, value: { ...legacy, autoOA: true } },
    update: { value: { ...legacy, autoOA: true } },
  });
  const saved = (await admin.kaisen.settings()).config;
  assert.equal(saved.autoOA, false);
  assert.equal(saved.autoApprove, false);
  await assert.rejects(() => set({ autoApprove: true }), /自动审批人名单/);
  assert.equal(saved.callback, false);
  assert.equal(ksConfigSchema.parse({}).callback, true);
  for (const key of Object.keys(legacy)) assert(!(key in saved));
  await set({ authorized: [] });
  const a = await push(1),
    b = await push(2);
  assert.notEqual(a, b);
  await rejected(() => basic.kaisen.submit(bank(a)));
  assert.equal((await prisma.ticket.findUniqueOrThrow({ where: { id: a } })).contactCount, 0);
  await rejected(() => co.kaisen.detail(a));
  await rejected(() => close(a, KS_AGREED));
  await set({ authorized: ["KAISEN"] });
  const beforeLogs = await prisma.processLog.count({ where: { ticketId: a } });
  for (const branch of [undefined, "", "  "])
    await assert.rejects(
      () => basic.kaisen.submit({ ...bank(a), branch }),
      /请填写本人完整银行卡号、开户行和开户支行/,
    );
  await rejected(() => basic.kaisen.submit({ ...bank(a), same: false, actual: "1.23" }));
  const one = (
    await basic.kaisen.submit({
      ...bank(a),
      same: false,
      actual: "143.67",
      amountReason: "客户确认",
    })
  ).id;
  await rejected(() => basic.kaisen.submit(bank(a)));
  const uncontacted = await prisma.ticket.findUniqueOrThrow({ where: { id: a } });
  assert.equal(uncontacted.contactCount, 0);
  assert.equal(uncontacted.status, "assigned");
  assert.equal(await prisma.processLog.count({ where: { ticketId: a } }), beforeLogs);
  assert.equal((await admin.kaisen.overview({ page: 1, q: "" })).pendingCount, 1);
  console.log("PASS 支行必填，零联系独立提交并进入队列，工单状态和处理记录不变");
  const expectedRecipient = {
    name: "模拟测试",
    account: mockCard,
    bank: "测试行",
    branch: "测试支行",
  };
  const card = (await basic.kaisen.detail(a)).record.transfers[0];
  assert.deepEqual(card.recipient, expectedRecipient);
  assert(!("encrypted" in card || "masked" in card));
  assert(
    !(await prisma.ksTransfer.findUniqueOrThrow({ where: { id: one } })).encrypted.includes(
      mockCard,
    ),
  );
  assert.equal(await makeBatch(null), null);
  const two = (await basic.kaisen.submit(bank(b))).id;
  const races = await Promise.allSettled([makeBatch(null), makeBatch(null)]);
  const ids = races.filter((r) => r.status === "fulfilled" && r.value).map((r) => r.value);
  assert.equal(ids.length, 1);
  const batchId = ids[0];
  assert.equal((await admin.kaisen.batch(batchId)).batch.total, "431.67");
  console.log("PASS 幂等、受限账号、授权、并发组批及差额");
  const n = "manual-" + run;
  await admin.kaisen.decision({ action: "submit", id: batchId, oaNo: n });
  const success = {
    id: one,
    ticketId: a,
    batchId,
    amount: "143.67",
    outcome: "paid",
    image: img(1),
  };
  await post("result", success, 400);
  await hook({ kind: "decision", data: { action: "approve", id: batchId, oaNo: n } });

  for (const mode of ["bank", "policy"]) {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await post("export", { id: batchId, mode }));
    const sheet = workbook.worksheets[0];
    assert.equal(sheet.actualRowCount, 3);
    if (mode === "bank") {
      assert.equal(workbook.worksheets[1].actualRowCount, 459);
      assert.equal(workbook.worksheets[1].name, "参与者行号对照表");
      assert.equal(sheet.name, "转账数据");
      assert(sheet.getCell("B1").note);
      assert.equal(sheet.getCell("B1").fill.fgColor.argb, "FFFFFF00");
      assert.match(sheet.getCell("A2").text, /^KS[A-F0-9]{24}$/);
      assert.equal(sheet.getCell("B2").text, mockCard);
      assert.equal(sheet.getCell("B2").numFmt, "@");
      assert.equal(sheet.getCell("G2").numFmt, "@");
      assert.equal(sheet.getCell("H2").text, "保单退费");
      for (const col of ["D", "F", "I", "J", "K"]) assert.equal(sheet.getCell(col + "2").text, "");
    } else {
      assert.equal(sheet.getCell("E2").text, mockCard);
      assert.equal(sheet.columnCount, 8);
      assert.deepEqual(sheet.getRow(1).values.slice(1), [
        "申请日期",
        "工单号",
        "保单号",
        "收方名称",
        "收方账号",
        "收方开户行",
        "金额",
        "是否付款成功",
      ]);
      assert.match(sheet.getCell("A2").text, /年.*月.*日/);
    }
  }
  console.log("PASS 招行母版与保单附件导出");
  const file = await post("export", { id: batchId, plain: true });
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(file);
  const sheet = book.getWorksheet("凯森打款");
  assert.equal(sheet.columnCount, 14);
  assert.equal(sheet.getCell("G2").text, mockCard);
  const pos = sheet.getCell("B2").text === one ? 2 : 3;
  sheet.getCell("K" + pos).value = "成功";
  sheet.addImage(book.addImage({ buffer: Buffer.from(img(1), "base64"), extension: "png" }), {
    tl: { col: 13, row: pos - 1 },
    ext: { width: 48, height: 40 },
  });
  const other = 5 - pos;
  sheet.getCell("K" + other).value = "失败";
  sheet.getCell("L" + other).value = "测试拒绝";
  const body = Buffer.from(await book.xlsx.writeBuffer()).toString("base64");
  const preview = await post("import", { id: batchId, body });
  assert.equal(preview.summary.length, 2);
  assert.equal((await basic.kaisen.detail(a)).record.stage, "wait");
  assert.equal((await post("import", { id: batchId, body, hash: preview.hash })).applied, 2);
  assert.equal((await post("import", { id: batchId, body, hash: preview.hash })).applied, 0);
  assert.equal((await basic.kaisen.detail(b)).record.stage, "failed");
  assert.equal(
    await prisma.appNotification.count({
      where: { ticketId: b, targetUserId: user.id, title: "打款失败需线下退款" },
    }),
    1,
  );
  assert.equal((await prisma.ksTransfer.findUniqueOrThrow({ where: { id: two } })).state, "failed");
  const proof = await app.inject({
    method: "GET",
    url: "/api/kaisen/proofs/" + one,
    headers: { cookie },
  });
  assert.equal(proof.statusCode, 200);
  assert.equal(proof.rawPayload.toString("base64"), img(1));
  await post("result", { ...success, outcome: "failed", image: undefined, note: "冲突结果" }, 400);
  await rejected(() => close(a, UNPAID));
  await set({ paused: true, authorized: [] });
  const batchRows = (await admin.kaisen.batch(batchId)).items;
  assert.equal(batchRows.length, 2);
  for (const row of batchRows) {
    assert.equal(row.holder, expectedRecipient.name);
    assert.equal(row.account, mockCard);
    assert.equal(row.bank, "测试行");
    assert.equal(row.branch, "测试支行");
    assert(!("encrypted" in row || "masked" in row));
  }
  assert.deepEqual((await basic.kaisen.detail(a)).record.transfers[0].recipient, expectedRecipient);
  for (const denied of [
    basic,
    caller({ ...actor, isExternal: true }),
    caller({ ...actor, permissions: [] }),
  ]) {
    await assert.rejects(() => denied.kaisen.overview({ q: "" }), { code: "FORBIDDEN" });
    await assert.rejects(() => denied.kaisen.batch(batchId), { code: "FORBIDDEN" });
  }
  for (const denied of [
    co,
    caller({ ...actor, isExternal: true }),
    caller({ ...actor, permissions: [] }),
  ])
    await assert.rejects(() => denied.kaisen.detail(a), { code: "FORBIDDEN" });
  for (const route of ["reveal", "reveal-batch"])
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: "/api/kaisen/" + route,
          headers: { cookie },
          payload: { id: one },
        })
      ).statusCode,
      404,
    );
  await set({ authorized: ["KAISEN"] });
  console.log("PASS 已付和失败直接核对、暂停、外部及越权拒绝、旧接口移除");
  await prisma.completionStatus.update({ where: { id: KS_AGREED }, data: { active: false } });
  try {
    await rejected(() => basic.kaisen.receive({ id: a, note: "确认到账" }));
    assert.equal(await prisma.ksLog.count({ where: { ticketId: a, event: "回访 · 到账" } }), 0);
    assert.equal((await basic.kaisen.detail(a)).record.stage, "paid");
    assert.equal(await prisma.callbackDelivery.count({ where: { ticketId: a } }), 0);
  } finally {
    await prisma.completionStatus.update({ where: { id: KS_AGREED }, data: { active: true } });
  }
  await rejected(() => basic.kaisen.receive({ id: a, note: " " }));
  await basic.kaisen.receive({ id: a, note: "已核对到账" });
  assert.equal(await prisma.ksLog.count({ where: { ticketId: a, event: "回访 · 到账" } }), 1);
  await set({ paused: false, intake: false });
  const blocked = await push("stopped");
  assert.equal((await basic.kaisen.detail(blocked)).record.stage, "verify");
  await rejected(() => basic.kaisen.submit(bank(blocked)));
  const cb = await prisma.callbackDelivery.findFirstOrThrow({ where: { ticketId: a } });
  assert.equal(cb.actualAmount, "143.67");
  assert.equal(
    await prisma.ksLog.count({
      where: { ticketId: a, event: "人工结案", detail: "回传实付 143.67 元" },
    }),
    1,
  );
  await set({ callback: false });
  console.log("PASS OA 核实、Excel 浮动图片、失败原因、重复导入、实付回传");
  const reasons = admin.kaisenReserveReason;
  const oldConfig = await prisma.ksSettings.findUniqueOrThrow({ where: { id: 1 } });
  const custom = await reasons.create({ name: "隔离备用金原因" });
  await reasons.setActive({ id: custom.id, active: false });
  assert(!(await basic.kaisenReserveReason.options()).some((r) => r.id === custom.id));
  for (const reason of ["", "任意文字", custom.name]) {
    await assert.rejects(
      () => basic.kaisen.submit({ ...reserve(b), reason }),
      /请选择有效的改用备用金原因/,
    );
  }
  await reasons.setActive({ id: custom.id, active: true });
  assert((await basic.kaisenReserveReason.options()).some((r) => r.id === custom.id));
  const r2 = await basic.kaisen.submit({ ...reserve(b), reason: custom.name });
  assert.equal((await reasons.list()).find((r) => r.id === custom.id).usageCount, 1);
  await assert.rejects(() => reasons.delete({ id: custom.id }), /无法删除/);
  await reasons.update({ id: custom.id, name: "变更后的原因" });
  assert.equal(
    (await prisma.ksTransfer.findUniqueOrThrow({ where: { id: r2.id } })).changeReason,
    custom.name,
  );
  assert.deepEqual(await prisma.ksSettings.findUniqueOrThrow({ where: { id: 1 } }), oldConfig);
  console.log("PASS 备用金选项、无效原因拒绝、启用后提交、已用禁删、历史快照及独立配置");

  await post("result", {
    id: r2.id,
    ticketId: b,
    batchId: null,
    amount: "288",
    outcome: "paid",
    image: img(2),
  });
  await visit(b, "lost");
  assert.deepEqual((await basic.kaisen.detail(b)).progress, {
    recent: "回访 · 失联",
    lost: 1,
    canClose: false,
  });
  await rejected(() => close(b, KS_LOST));
  await visit(b, "lost");
  assert((await basic.kaisen.detail(b)).progress.canClose);
  await close(b, KS_LOST);
  async function skipped(ticketId) {
    const row = await prisma.ticket.findUniqueOrThrow({
      where: { id: ticketId },
      include: { ksCase: true },
    });
    assert.equal(row.status, "completed");
    assert.equal(row.ksCase.stage, "closed");
    assert.equal(await prisma.callbackDelivery.count({ where: { ticketId } }), 0);
    assert.equal(
      await prisma.processLog.count({
        where: {
          ticketId,
          action: "status_change",
          remark: "确认完结；凯森未开启弘梵回传，暂不回传",
        },
      }),
      1,
    );
    assert.equal(
      await prisma.ksLog.count({
        where: {
          ticketId,
          event: "人工结案",
          detail: "实付 288.00 元（未开启弘梵回传，暂不回传）",
        },
      }),
      1,
    );
  }
  await skipped(b);
  await set({ intake: true });
  assert.equal((await basic.kaisen.detail(b)).record.transfers.length, 2);
  const t = await push(3);
  await visit(t, "unpaidLost");
  await close(t, UNPAID);
  assert.equal(await prisma.callbackDelivery.count({ where: { ticketId: t } }), 0);
  console.log("PASS 备用金二次打款、已退失联、未退费免回传");
  const d = await push(4);
  const { id } = await basic.kaisen.submit(bank(d));
  const batch = await makeBatch(null, new Date(Date.now() + 7201000));
  assert(batch);
  const no = run + "-manual";
  await admin.kaisen.decision({ action: "submit", id: batch, oaNo: no });
  await rejected(() => admin.kaisen.dissolve({ id: batch, note: "禁止解散" }));
  await admin.kaisen.decision({ action: "approve", id: batch, oaNo: no });
  const res = {
    kind: "result",
    data: { id, ticketId: d, batchId: batch, amount: "288", outcome: "paid" },
  };
  await post("automation", res, 403, {});
  assert.equal((await hook(res)).state, "review");
  await rejected(() => basic.kaisen.submit(reserve(d)));
  await rejected(() => close(d, UNPAID));
  await hook({ ...res, data: { ...res.data, ticketId: a, image: img(3) } }, 400);
  await hook({ ...res, data: { ...res.data, image: img(1) } }, 400);
  await post("result", { ...res.data, image: img(3) });
  assert.equal((await hook({ ...res, data: { ...res.data, image: img(3) } })).state, "duplicate");
  await visit(d, "dispute");
  await visit(d, "lost");
  await visit(d, "lost");
  assert(!(await basic.kaisen.detail(d)).progress.canClose);
  await rejected(() => close(d, KS_LOST));
  await rejected(() => close(d, KS_AGREED));
  await visit(d, "received");
  await close(d, KS_AGREED);
  await skipped(d);
  console.log("PASS 弘梵开关默认关闭、两类结案零投递、日志及开启实付回传");
  console.log("PASS 两小时触发、人工提单、无图待核实、错单和重复截图、回调幂等");
  const x = await push(5, { merchantCode: "OTHER", productName: "凯森测试险" });
  assert.equal((await basic.kaisen.detail(x)).record.stage, "verify");
  await rejected(() => basic.kaisen.submit(bank(x)));
  await admin.kaisen.classify({
    ticketId: x,
    entity: "KAISEN",
    payChannel: "银行",
    kaisen: true,
    mode: "full",
    reason: "隔离测试",
  });
  await set({ paused: true });
  await rejected(() => basic.kaisen.submit(bank(x)));
  await set({ paused: false, autoOA: false });
  const y = await push(6, { merchantCode: "OTHER" });
  assert.equal(await basic.kaisen.detail(y), null);
  console.log("PASS 暂停保护、人工核实、非凯森隔离");
  const h = await push(7);
  await basic.kaisen.submit(bank(h));
  const rejectedId = await admin.kaisen.group();
  await admin.kaisen.decision({ action: "submit", id: rejectedId, oaNo: run + "-rejected" });
  await admin.kaisen.decision({
    action: "reject",
    id: rejectedId,
    oaNo: run + "-rejected",
    note: "修改资料",
  });
  assert.equal((await basic.kaisen.detail(h)).record.stage, "collect");
  await basic.kaisen.submit(bank(h));
  const j = await push(8);
  await basic.kaisen.submit(bank(j));
  const initial = globalThis.fetch;
  Object.assign(process.env, {
    KS_OA_FIELDS: JSON.stringify({
      batch: "b",
      total: "money",
      count: "count",
      link: "link",
      items: "rows",
      transfer: "line",
      work: "work",
      amount: "price",
      result: "result",
      note: "note",
      proof: "proof",
    }),
    KS_FEISHU_APP_ID: "dummy",
    KS_FEISHU_SECRET: randomUUID(),
    KS_APPROVAL_CODE: "QA",
    KS_OA_USER_ID: "QA",

    KS_OA_FILE_HOSTS: "files.invalid",
  });
  let posted;
  try {
    globalThis.fetch = async (url, init) => {
      url = String(url);
      if (url.endsWith("/internal")) return Response.json({ code: 0, tenant_access_token: "MOCK" });
      if (url.endsWith("/instances")) {
        posted = JSON.parse(init.body);
        assert(!posted.form.includes(mockCard));
        return Response.json({ code: 0, data: { instance_code: "TEST-" + run } });
      }
      if (url.endsWith("TEST-" + run + "?locale=zh-CN")) {
        const form = JSON.parse(posted.form);
        const values = form.find((x) => x.id === "rows").value;
        assert.equal(values.length, 2);
        values[0].push(
          { id: "result", value: "成功" },
          { id: "proof", value: ["https://files.invalid/r"] },
        );
        values[1].push({ id: "result", value: "失败" }, { id: "note", value: "测试银行拒付" });
        return Response.json({
          code: 0,
          data: {
            approval_code: "QA",
            uuid: posted.uuid.toUpperCase(),
            status: "APPROVED",
            form: JSON.stringify(form),
          },
        });
      }
      if (url === "https://files.invalid/r") return new Response(Buffer.from(img(8), "base64"));
      throw Error("no network");
    };
    await set({ autoOA: true });
    const oid = await makeBatch(null);
    await dispatch(oid);
    assert.equal(posted.uuid, oid);
    await sync(oid);
    assert.equal((await admin.kaisen.batch(oid)).batch.state, "finished");
    assert.equal((await basic.kaisen.detail(h)).record.stage, "paid");
    assert.equal((await basic.kaisen.detail(j)).record.stage, "failed");
    console.log("PASS 驳回重提、飞书请求与明细回读（模拟传输）、按行图文关联");
  } finally {
    globalThis.fetch = initial;
  }
  await set({ autoOA: false, autoBatch: false, manual: true });
  const uiTicket = await push(9);
  await basic.kaisen.submit(bank(uiTicket));
  await tick(new Date(Date.now() + 25 * 3600000));
  assert(!(await basic.kaisen.detail(uiTicket)).logs.some((l) => l.event === "待打款提醒"));
  const uiBatch = await admin.kaisen.group();
  await admin.kaisen.decision({ id: uiBatch, oaNo: run + "-UI", action: "submit" });
  await tick(new Date(Date.now() + 3 * 3600000));
  assert((await admin.kaisen.batch(uiBatch)).batch.remindedAt);
  const targets = await prisma.appNotification.findMany({
    where: { title: "凯森 OA 审批超时", content: { contains: uiBatch } },
  });
  assert(targets.length > 0);
  for (const t of targets) {
    const agent = await prisma.user.findUniqueOrThrow({
      where: { id: t.targetUserId },
      include: { role: true },
    });
    assert(effectivePermissions(agent.role).includes("payout.manage"));
  }

  await admin.kaisen.decision({ id: uiBatch, oaNo: run + "-UI", action: "approve" });
  await set({ manual: false });
  await post("export", { id: uiBatch, plain: false }, 403);
  await set({ manual: true, paused: true });
  await post("export", { id: uiBatch, plain: false }, 400);
  await rejected(() => admin.kaisen.group());
  await post(
    "result",
    {
      ...success,
      batchId: uiBatch,
      id: (await admin.kaisen.batch(uiBatch)).items[0].id,
      ticketId: uiTicket,
      amount: "288",
      image: img(9),
    },
    400,
  );
  await set({ paused: false, autoBatch: true });
  console.log("PASS 站内催办与单功能关闭、恢复");
  const old = await push(10, {
    merchantCode: undefined,
    paymentChannel: undefined,
    refundType: undefined,
  });
  assert(
    (await admin.ticket.list({ ks: "untagged", search: run })).items.some((x) => x.id === old),
  );
  await admin.kaisen.classify({
    ticketId: old,
    entity: "OTHER",
    kaisen: false,
    reason: "历史单核验",
    payChannel: "测试",
    mode: "cash",
  });
  assert(
    !(await admin.ticket.list({ ks: "untagged", search: run })).items.some((x) => x.id === old),
  );
  await set({ batchSize: 10, waitMinutes: 120 });
  for (let idx = 1; idx <= 10; idx++) {
    const i = await push("batch-" + idx);
    await basic.kaisen.submit(bank(i));
    if (idx === 9) assert.equal(await makeBatch(null), null);
  }
  const ten = await makeBatch(null);
  assert.equal((await admin.kaisen.batch(ten)).batch.count, 10);
  const before = await prisma.ksTransfer.findMany({ where: { batchId: ten } });
  await admin.kaisen.dissolve({ id: ten, note: "确认未提报" });
  const summary = await admin.kaisen.overview({ page: 1, q: "" });
  assert.equal(summary.pendingCount, 10);
  assert(summary.next > Date.now() + 30000);
  for (const r of before) {
    const now = await prisma.ksTransfer.findUniqueOrThrow({
      where: { id: r.id },
      include: { case: true },
    });
    assert.equal(now.state, "waiting");
    assert.equal(now.batchId, null);
    assert.equal(now.case.stage, "wait");
    assert.equal(now.encrypted, r.encrypted);
    assert.equal(summary.pending.find((x) => x.id === r.id).account, mockCard);
  }
  assert.equal(await makeBatch(null, new Date(Date.now() + 31000)), null);
  assert(await makeBatch(null, new Date(Date.now() + 301000)));
  await set({ reserve: false });
  const direct = await push(11);
  await rejected(() => basic.kaisen.submit(reserve(direct)));
  await set({ reserve: true });
  const reserveItem = await basic.kaisen.submit({ ...reserve(direct), method: "alipay" });
  await post("result", {
    id: reserveItem.id,
    ticketId: direct,
    batchId: null,
    amount: "288",
    outcome: "paid",
    image: img(11),
  });
  await visit(direct, "received");
  await close(direct, KS_AGREED);
  console.log("PASS 历史未核实筛选、10 笔阈值、解散冷却、支付宝免银行资料");
  const active = await push(12);
  await prisma.ticket.update({ where: { id: active }, data: { contactCount: 0 } });
  const oldLogs = await prisma.processLog.count({ where: { ticketId: active } });
  await basic.kaisen.submit(bank(active));
  const current = await prisma.ticket.findUniqueOrThrow({ where: { id: active } });
  assert.equal(current.status, "processing");
  assert.equal(current.contactCount, 0);
  assert.equal(await prisma.processLog.count({ where: { ticketId: active } }), oldLogs);
  await basic.ticket.addComment({ ticketId: active, remark: "独立跟进" });
  assert.equal((await prisma.ticket.findUniqueOrThrow({ where: { id: active } })).contactCount, 1);
  await set({ autoOA: false, autoResult: false });
  const manualBatch = await admin.kaisen.group();
  process.env.KS_OA_OPEN_ID = "open-test";
  process.env.KS_OA_FIELDS = JSON.stringify({
    statics: [{ id: "s", type: "input", value: "test" }],
    attachments: "files",
    amount: "money",
    reason: "reason",
  });
  const operator = caller({
    ...actor,
    permissions: [...actor.permissions, "payout.reveal", "payout.proof"],
  });
  let approvalCalls = 0;
  const identity = { approval_code: "qa", uuid: manualBatch.toUpperCase() };
  let step = 1,
    contacts = 0,
    reads = 0;
  let stage = "auth",
    instances = 0,
    uploads = 0,
    comments = 0;
  try {
    globalThis.fetch = async (url, init) => {
      const path = String(url);
      if (path.endsWith("/internal") && stage === "auth")
        return Response.json({ code: 10003, msg: "sensitive-auth-message" });
      if (path.endsWith("/internal"))
        return Response.json({ code: 0, tenant_access_token: "test-token" });
      if (path.endsWith("/file/upload")) {
        assert.equal(init.body.get("type"), "attachment");
        assert(init.body.get("content").size > 1000);
        uploads++;
        if (stage === "upload" && uploads === 2)
          return Response.json({ code: 12001, msg: "sensitive-upload-message" });
        if (stage === "missing") return Response.json({ code: 0, data: {} });
        if (stage === "timeout")
          return Response.json({ code: 0, data: { file_code: "legacy-" + uploads } });
        return Response.json({
          code: 0,
          data: { code: "REAL-CODE-" + uploads, url: "https://example.invalid/file" },
          msg: "success",
        });
      }
      if (path.endsWith("/instances")) {
        instances++;
        if (stage === "timeout") throw new Error("sensitive-timeout-message");
        const req = JSON.parse(init.body);
        assert.equal(req.open_id, "open-test");
        assert(!req.user_id);
        const fields = JSON.parse(req.form);
        assert.deepEqual(fields.find((f) => f.type === "attachmentV2").value, [
          "REAL-CODE-1",
          "REAL-CODE-2",
        ]);
        assert.equal(fields.find((f) => f.type === "amount").currency, "CNY");
        assert(fields.find((f) => f.type === "textarea").value.includes(manualBatch));
        return Response.json({ code: 0, data: { instance_code: "MOCK-" + run } });
      }
      if (path.includes("/comments?")) {
        assert(path.includes("user_id_type=open_id"));
        comments++;
        return Response.json({ code: 0, data: { items: [] } });
      }
      if (path.includes("/contact/v3/users/")) {
        contacts++;
        assert(path.endsWith("?user_id_type=open_id"));
        return Response.json({ code: 0, data: { user: { name: "张三" } } });
      }
      if (path.endsWith("/approval/v4/tasks/approve?user_id_type=open_id")) {
        approvalCalls++;
        assert.equal(init.method, "POST");
        assert.deepEqual(JSON.parse(init.body), {
          approval_code: "QA",
          instance_code: "MOCK-" + run,
          user_id: "ou_test",
          task_id: "t",
          comment: "凯森打款系统自动审批通过",
        });
        if (approvalCalls === 1) return Response.json({ code: 12345, msg: "private-error" });
        step = 2;
        return Response.json({ code: 0 });
      }
      if (path.endsWith("MOCK-" + run + "?locale=zh-CN")) {
        reads++;
        if (step === 0) throw Error("offline");
        const node_name = step === 1 ? "付款复核" : "部门负责人";
        const task = {
          status: step === 3 ? "REJECTED" : "PENDING",
          node_name,
          open_id: "ou_test",
          id: "t",
        };
        return Response.json({
          code: 0,
          data: {
            ...identity,
            serial_number: "209901010001",
            status: step === 3 ? "REJECTED" : "PENDING",
            task_list: [task, task],
            timeline: [
              { type: "START", create_time: "1800000000000" },
              ...(step === 3
                ? [
                    {
                      type: "REJECT",
                      task_id: "t",
                      comment: "金额有误",
                      create_time: "1800000003000",
                    },
                  ]
                : []),
            ],
          },
        });
      }
      if (path.endsWith("OK-" + run + "?locale=zh-CN"))
        return Response.json({ code: 0, data: { approval_code: "QA", status: "APPROVED" } });
      throw Error("unexpected transport");
    };
    await rejected(() => basic.kaisen.sendOA(manualBatch));
    for (const [phase, expected] of [
      ["auth", "code=10003"],
      ["upload", "code=12001"],
      ["missing", "文件编号"],
    ]) {
      stage = phase;
      uploads = 0;
      await assert.rejects(
        () => operator.kaisen.sendOA(manualBatch),
        (error) =>
          error.message.includes(expected) &&
          error.message.includes("可直接重试") &&
          !error.message.includes("sensitive"),
      );
      const failed = (await admin.kaisen.batch(manualBatch)).batch;
      assert.equal(failed.state, "draft");
      assert.equal(failed.connector, null);
      assert.equal(failed.oaNo, null);
      assert(failed.lastError.includes(expected) && !failed.lastError.includes("sensitive"));
      assert.equal(instances, 0);
    }
    stage = "success";
    uploads = 0;
    await operator.kaisen.sendOA(manualBatch);
    assert.equal(instances, 1);
    assert.equal((await admin.kaisen.batch(manualBatch)).batch.lastError, null);
    assert.equal((await admin.kaisen.batch(manualBatch)).batch.state, "submitted");
    await rejected(() => operator.kaisen.sendOA(manualBatch));
    assert.equal(uploads, 2);
    for (let i = 0; i < 100 && !reads; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(reads, 1);
    await operator.kaisen.sync(manualBatch);
    const progressCount = () =>
      prisma.ksLog.count({ where: { batchId: manualBatch, event: "飞书审批进度" } });
    const snapshot = (await admin.kaisen.batch(manualBatch)).batch.oaProgress;
    assert.equal(snapshot.serialNumber, "209901010001");
    assert.deepEqual(snapshot.pending, [{ nodeName: "付款复核", name: "张三", openId: "ou_test" }]);
    const draft = await prisma.ksBatch.create({
      data: { createdBy: "test", count: 1, total: 100n, state: "draft" },
    });
    const approved = await prisma.ksBatch.create({
      data: {
        createdBy: "test",
        count: 1,
        total: 100n,
        state: "submitted",
        connector: "feishu",
        oaNo: "OK-" + run,
      },
    });
    const previousReads = reads;
    await runOA({ ...cfg, paused: true }, new Date());
    assert.equal(reads, previousReads);
    step = 0;
    await runOA(cfg, new Date());
    const retryable = (await admin.kaisen.batch(manualBatch)).batch;
    assert.equal(retryable.state, "submitted");
    assert(retryable.lastError);
    step = 1;
    await runOA(cfg, new Date());
    assert.equal((await admin.kaisen.batch(manualBatch)).batch.lastError, null);
    await runOA(cfg, new Date());
    assert.equal(reads, previousReads + 3);
    assert.equal(await progressCount(), 1);
    assert.equal((await admin.kaisen.batch(approved.id)).batch.state, "approved");
    assert.equal((await admin.kaisen.batch(draft.id)).batch.state, "draft");
    assert.equal(comments, 0);
    assert.equal(instances, 1);
    assert.equal(contacts, 1);
    assert.equal(approvalCalls, 0);
    process.env.KS_OA_AUTO_APPROVE_OPEN_IDS = "ou_test";
    await set({ autoApprove: false });
    const offReads = reads;
    await sync(manualBatch);
    assert.equal(reads, offReads + 1);
    assert.equal(approvalCalls, 0);
    await set({ autoApprove: true });
    process.env.KS_OA_AUTO_APPROVE_OPEN_IDS = "unlisted";
    await sync(manualBatch);
    assert.equal(approvalCalls, 0);
    process.env.KS_OA_AUTO_APPROVE_OPEN_IDS = " , ou_test , ";
    const uuid = identity.uuid;
    delete identity.uuid;
    await sync(manualBatch);
    assert.equal(approvalCalls, 0);
    identity.uuid = uuid;
    await sync(manualBatch);
    assert.equal(approvalCalls, 1);
    assert.equal(
      (
        await prisma.ksLog.findFirstOrThrow({
          where: { event: "自动审批失败", batchId: manualBatch },
        })
      ).detail,
      "code=12345",
    );
    const beforeApprove = reads;
    await runOA(cfg, new Date());
    assert.equal(approvalCalls, 2);
    assert.equal(reads, beforeApprove + 2);
    assert.equal(
      await prisma.ksLog.count({
        where: {
          actor: "scheduler",
          event: "自动审批通过",
          detail: "付款复核 · t",
          batchId: manualBatch,
        },
      }),
      1,
    );
    await sync(manualBatch);
    assert.equal(approvalCalls, 2);
    await set({ autoApprove: false });
    delete process.env.KS_OA_AUTO_APPROVE_OPEN_IDS;
    console.log("PASS 指定节点开关关闭与恢复、审批白名单、缺 UUID 拒绝、错误脱敏、成功刷新和防重");
    assert.equal(await progressCount(), 2);
    const listed = await admin.kaisen.overview({ page: 1, q: manualBatch });
    assert.equal(listed.batches[0].oaProgress.pending[0].nodeName, "部门负责人");
    step = 3;
    const matching = { ...identity };
    identity.uuid = matching.uuid.slice(0, -1) + (matching.uuid.endsWith("0") ? "1" : "0");
    await assert.rejects(() => operator.kaisen.sync(manualBatch), /审批不匹配/);
    identity.uuid = matching.uuid;
    identity.approval_code = "qa-extra";
    await assert.rejects(() => operator.kaisen.sync(manualBatch), /审批不匹配/);
    assert.equal(await progressCount(), 2);
    assert.equal((await admin.kaisen.batch(manualBatch)).batch.state, "submitted");
    identity.approval_code = matching.approval_code;
    await runOA(cfg, new Date());
    const rejectedBatch = await admin.kaisen.batch(manualBatch);
    assert.equal(rejectedBatch.batch.state, "rejected");
    assert.equal(rejectedBatch.batch.oaProgress.rejected.comment, "金额有误");
    assert.equal(rejectedBatch.items[0].note, "张三 驳回：金额有误");
    assert.equal(await progressCount(), 3);
    console.log("PASS 大写 UUID 通过与驳回同步、模板编码大小写兼容、不同 UUID 和模板严格拒绝");
    assert.equal(contacts, 1);
    assert.equal(comments, 0);
    assert.equal(instances, 1);
    console.log(
      "PASS 初始同步、双开关关闭时仅同步审批、暂停、进度去重、切换节点、驳回人与意见、无自动草稿或评论",
    );

    const timeoutTicket = await push("timeout");
    await basic.kaisen.submit(bank(timeoutTicket));
    const timeoutBatch = await admin.kaisen.group();
    stage = "timeout";
    uploads = 0;
    await assert.rejects(() => operator.kaisen.sendOA(timeoutBatch), /提交状态待核实/);
    const uncertain = (await admin.kaisen.batch(timeoutBatch)).batch;
    assert.equal(uncertain.state, "uncertain");
    assert.equal(uncertain.connector, "feishu");
    assert(!uncertain.lastError.includes("sensitive"));
    await rejected(() => operator.kaisen.sendOA(timeoutBatch));
    assert.equal(uploads, 2);
    assert.equal(instances, 2);
    console.log("PASS 授权、第二附件、编号缺失退草稿，真实编号重试，旧编号兼容，创建超时防重");
    console.log("PASS 关闭自动提单时手动双附件审批与评论拉取（模拟传输）");
  } finally {
    globalThis.fetch = initial;
  }
  console.log("PASS 处理中零联系可提交，普通跟进独立增加联系次数");
  const last = new Date("2025-02-28T23:59:59.999+08:00"),
    next = new Date("2025-03-01T00:00:00+08:00");
  const summaryIds = Array.from({ length: 23 }, () => randomUUID());
  await prisma.ksBatch.createMany({
    data: summaryIds.map((id, i) => ({
      id,
      state: i === 21 ? "rejected" : "approved",
      count: 1,
      total: 101n,
      createdBy: "qa",
      createdAt: i === 22 ? next : last,
      oaNo: "QA-" + id,
    })),
  });
  const kind = await prisma.ticketKind.findUniqueOrThrow({ where: { key: "refund_exception" } });
  async function detail(
    state,
    method,
    cents,
    createdAt,
    paidAt = null,
    resultAt = null,
    batchId = null,
  ) {
    const t = await prisma.ticket.create({
      data: {
        source: "jb-insurance",
        kindId: kind.id,
        slaAnchorAt: last,
        ksCase: { create: { entity: "KAISEN", mode: "cash", payChannel: "bank", stage: "wait" } },
      },
    });
    const transferId = randomUUID();
    await prisma.ksTransfer.create({
      data: {
        id: transferId,
        ticketId: t.id,
        state,
        method,
        cents,
        createdAt,
        paidAt,
        resultAt,
        batchId,
        creatorId: "qa",
        encrypted: boxed(
          "account/" + transferId,
          Buffer.from(JSON.stringify(expectedRecipient)),
        ).toString("base64"),
        masked: "test",
      },
    });
    return t.workOrderNumber;
  }
  const work = await detail("paid", "bank", 101, next, last, next, summaryIds[0]);
  await detail("paid", "wechat", 202, next, null, last);
  await detail("paid", "alipay", 303, last);
  await detail("paid", "bank", 444, last, next, last);
  await detail("waiting", "bank", 5, last);
  await detail("batched", "bank", 6, last, null, null, summaryIds[1]);
  await detail("review", "bank", 7, last, null, null, summaryIds[2]);
  await detail("failed", "alipay", 8, last, null, next);
  await detail("void", "bank", 999, last);
  const overview = (args = {}) =>
    admin.kaisen.overview({ page: 1, q: "", from: "2025-02-28", to: "2025-02-28", ...args });
  for (const bad of [{ from: "2025-03-01" }, { to: "2025-02-29" }, { from: "2023-01-01" }])
    await rejected(() => overview(bad));
  const firstPage = await overview(),
    secondPage = await overview({ page: 2 });
  assert.equal(firstPage.count, 22);
  assert.equal(firstPage.batches.length, 10);
  assert.equal(secondPage.batches.length, 10);
  assert.deepEqual(firstPage.summary, secondPage.summary);
  assert.deepEqual(firstPage.summary, {
    batchCount: 21,
    batchTransferCount: 21,
    batchTotalCents: 2121,
    paidCents: 606,
    paidCount: 3,
    bankPaidCents: 101,
    bankPaidCount: 1,
    reservePaidCents: 505,
    reservePaidCount: 2,
    pendingCents: 11,
    pendingCount: 2,
    issueCents: 15,
    issueCount: 2,
  });
  for (const q of [work, summaryIds[0], "QA-" + summaryIds[0]]) {
    const view = await overview({ q });
    assert.equal(view.count, 1);
    assert.equal(view.summary.batchTotalCents, 101);
    assert.equal(view.summary.paidCents, 101);
    assert.equal(view.summary.pendingCount, 0);
  }
  assert.deepEqual(firstPage.bankSummary, {
    totalCount: 4,
    totalCents: 119,
    paidCount: 1,
    paidCents: 101,
    waitingCount: 1,
    waitingCents: 5,
    batchedCount: 1,
    batchedCents: 6,
    issueCount: 1,
    issueCents: 7,
  });
  for (const [bankState, states] of [
    ["paid", ["paid"]],
    ["pending", ["batched", "waiting"]],
    ["issue", ["review"]],
  ]) {
    const v = await overview({ bankState });
    assert.equal(v.bankCount, states.length);
    assert.deepEqual(v.banks.map((r) => r.state).sort(), states);
    assert.deepEqual(v.bankSummary, firstPage.bankSummary);
    assert.deepEqual(v.summary, firstPage.summary);
  }
  const paidBank = (await overview({ q: work })).banks[0];
  assert.equal(paidBank.batchId, summaryIds[0]);
  assert.equal(paidBank.oaNo, "QA-" + summaryIds[0]);
  const combo = await overview({
    q: "qa-" + summaryIds[0].toUpperCase(),
    bankQ: work.toLowerCase(),
    bankState: "paid",
  });
  assert.equal(combo.bankCount, 1);
  assert.equal(combo.banks[0].id, paidBank.id);
  for (const bankQ of [
    paidBank.id.toUpperCase(),
    "qa-" + summaryIds[0],
    work.toLowerCase(),
    summaryIds[0].toUpperCase(),
  ]) {
    const v = await overview({ bankQ });
    assert.equal(v.bankCount, 1);
    assert.equal(v.banks[0].id, paidBank.id);
    assert.deepEqual(v.bankSummary, firstPage.bankSummary);
    assert.deepEqual(v.summary, firstPage.summary);
  }
  assert.equal((await overview({ bankQ: paidBank.id, bankState: "issue" })).bankCount, 0);
  assert.equal(
    (await overview({ bankQ: paidBank.id, from: "2025-03-01", to: "2025-03-01" })).bankCount,
    0,
  );
  assert.equal((await overview({ q: paidBank.id.toUpperCase() })).count, 1);
  const tomorrow = await overview({ from: "2025-03-01", to: "2025-03-01" });
  assert.equal(tomorrow.summary.batchCount, 1);
  assert.equal(tomorrow.summary.paidCents, 444);
  console.log("PASS 上海跨日边界、非法范围、驳回剔除、分页、搜索及全部金额口径");
  const reserves = await admin.kaisen.overview({ q: "SIM-" + run, page: 1 });
  assert.equal(reserves.reserveCount, 2);
  assert.deepEqual(reserves.reserves.map((r) => r.method).sort(), ["alipay", "wechat"]);
  assert.equal(reserves.reserveSummary.paidCents, reserves.summary.reservePaidCents);
  assert.equal(
    (await basic.kaisen.detail(direct)).record.transfers[0].recipient.account,
    "mock-" + run,
  );
  for (const r of reserves.reserves) {
    assert(r.hasProof && r.account === "mock-" + run && r.holderName === "模拟测试");
    assert.deepEqual(
      Object.keys(r).sort(),
      [
        "id",
        "ticketId",
        "workOrderNumber",
        "policyNo",
        "holderName",
        "method",
        "account",
        "bank",
        "branch",
        "cents",
        "state",
        "changeReason",
        "amountReason",
        "resultNote",
        "createdAt",
        "paidAt",
        "resultAt",
        "hasProof",
      ].sort(),
    );
  }
  const receiver = reserves.reserves.find((r) => r.id === reserveItem.id);
  const searchDetails = (filters = {}) =>
    admin.kaisen.overview({ q: "sim-" + run, bankPageSize: 100, ...filters });
  const baseline = await searchDetails();
  const target = baseline.banks.find((r) => r.id === one);
  assert(target);
  for (const bankQ of [
    target.workOrderNumber.toLowerCase(),
    one.toUpperCase(),
    n.toUpperCase(),
    "客户确认",
    "•••• 1234",
    "模拟测试",
    "SIM-" + run,
  ]) {
    const v = await searchDetails({ bankQ });
    assert(v.banks.some((r) => r.id === one));
    assert.equal(v.bankCount, v.banks.length);
    assert.deepEqual(v.reserveSummary, baseline.reserveSummary);
    assert.deepEqual(v.summary, baseline.summary);
  }
  for (const reserveQ of [
    receiver.workOrderNumber.toLowerCase(),
    receiver.id.toUpperCase(),
    run + "-11",
    "客户不愿提供银行卡信息",
  ]) {
    const v = await searchDetails({ reserveQ, bankQ: one });
    assert.equal(v.reserveCount, 1);
    assert.equal(v.reserves[0].id, receiver.id);
    assert.equal(v.bankCount, 1);
    assert.equal(v.banks[0].id, one);
    assert.deepEqual(v.reserveSummary, baseline.reserveSummary);
  }
  for (const reserveQ of ["模拟测试", "SIM-" + run, "•••• " + run.slice(-4)])
    assert.equal((await searchDetails({ reserveQ })).reserveCount, 2);
  assert.equal(
    (await searchDetails({ reserveMethod: "wechat", reserveQ: receiver.id })).reserveCount,
    0,
  );
  assert.equal((await searchDetails({ q: receiver.id })).reserveCount, 1);
  assert.equal((await searchDetails({ q: "•••• " + run.slice(-4) })).reserveCount, 2);
  const miss = await searchDetails({ bankQ: "MISS-NONE", reserveQ: "MISS-NONE" });
  assert.equal(miss.bankCount + miss.reserveCount + miss.banks.length + miss.reserves.length, 0);
  assert.deepEqual(miss.summary, baseline.summary);
  console.log("PASS 双明细搜索、日期及全局交集、跨字段计数、全量汇总不变");
  for (const q of [receiver.workOrderNumber, run + "-11"]) {
    const view = await admin.kaisen.overview({ q, page: 1 });
    assert.equal(view.reserveCount, 1);
    assert.equal(view.reserves[0].id, reserveItem.id);
  }
  assert.equal((await admin.kaisen.overview({ q: "模拟测试", page: 1 })).reserveCount, 2);
  await rejected(() => basic.kaisen.overview({ q: "", page: 1 }));
  await rejected(() => overview({ reservePage: 0 }));
  await rejected(() => overview({ reserveMethod: "bank" }));
  for (let i = 0; i < 21; i++) await detail("waiting", "wechat", 1, last);
  await detail("batched", "alipay", 16, last);
  await detail("review", "wechat", 32, last);
  await detail("void", "wechat", 99, last);
  await detail("paid", "alipay", 64, next, last, next);
  await detail("paid", "wechat", 128, last, next, last);
  const v1 = await overview(),
    v2 = await overview({ reservePage: 2 });
  assert.equal(v1.reserveCount, 27);
  assert.equal(v1.reserves.length, 10);
  assert.equal(v2.reserves.length, 10);
  assert.deepEqual(v1.batches, v2.batches);
  assert.deepEqual(v1.reserveSummary, v2.reserveSummary);
  assert.deepEqual(v1.reserveSummary, {
    totalCount: 27,
    totalCents: 646,
    paidCount: 3,
    paidCents: 569,
    waitingCount: 22,
    waitingCents: 37,
    issueCount: 2,
    issueCents: 40,
    wechatCount: 23,
    wechatCents: 255,
    wechatPaidCount: 1,
    wechatPaidCents: 202,
    alipayCount: 4,
    alipayCents: 391,
    alipayPaidCount: 2,
    alipayPaidCents: 367,
  });
  const rows = [...v1.reserves, ...v2.reserves, ...(await overview({ reservePage: 3 })).reserves];
  assert.equal(new Set(rows.map((r) => r.id)).size, 27);
  assert(rows.every((r) => !r.hasProof && r.state !== "void"));
  assert(
    rows.every(
      (r, i) =>
        !i ||
        rows[i - 1].createdAt > r.createdAt ||
        (rows[i - 1].createdAt.getTime() === r.createdAt.getTime() && rows[i - 1].id > r.id),
    ),
  );
  for (const [reserveMethod, count] of [
    ["wechat", 23],
    ["alipay", 4],
  ]) {
    const v = await overview({ page: 2, reserveMethod });
    assert.equal(v.reserveCount, count);
    assert.equal(v.reserves.length, Math.min(count, 10));
    assert(v.reserves.every((r) => r.method === reserveMethod));
    assert.deepEqual(v.reserveSummary, v1.reserveSummary);
    assert.deepEqual(v.summary, v1.summary);
  }
  assert.equal(
    (await overview({ from: "2025-03-01", to: "2025-03-01" })).reserveSummary.totalCents,
    128,
  );
  for (const key of ["pageSize", "bankPageSize", "pendingPageSize", "reservePageSize"])
    await rejected(() => overview({ [key]: 11 }));
  await rejected(() => overview({ bankState: "void" }));
  await set({ batchSize: 15, autoBatch: true, authorized: ["KAISEN"] });
  for (let i = 1; i <= 24; i++) {
    const ticket = await push("qa-wait-" + i);
    const transfer = await basic.kaisen.submit(bank(ticket));
    await prisma.ksTransfer.update({
      where: { id: transfer.id },
      data: { createdAt: new Date(last.getTime() - 30000 + i * 1000), cents: i },
    });
  }
  const q1 = await overview(),
    q2 = await overview({ pendingPage: 2, bankPage: 2, q: "not-a-match" });
  assert.equal(q1.pending.length, 10);
  assert.equal(q2.pending.length, 10);
  assert.equal(q2.pending[0].cents, 11);
  assert.equal(q2.bankCount, 0);
  assert.equal(q1.pendingCount, 24);
  assert.equal(q1.pending[0].holderName, "模拟测试");
  assert(q1.pending[0].policyNo);
  for (const row of [...q1.pending, ...q1.banks]) {
    assert.equal(row.account, mockCard);
    assert.equal(row.bank, "测试行");
    assert.equal(row.branch, "测试支行");
    assert(!("encrypted" in row || "masked" in row));
  }
  assert.deepEqual(q1.pendingGroupPreview, { count: 15, cents: 120 });
  assert.deepEqual(q2.pendingGroupPreview, q1.pendingGroupPreview);
  assert(q1.next <= Date.now() && q2.next <= Date.now());
  assert.equal(q1.bankCount, 28);
  assert.equal(q1.banks.length, 10);
  assert.equal(q1.bankSummary.totalCents, 419);
  assert.equal(q1.bankSummary.waitingCents, 305);

  for (const size of [10, 20, 50, 100]) {
    const v = await overview({
      pageSize: size,
      pendingPageSize: size,
      bankPageSize: size,
      reservePageSize: size,
    });
    for (const [key, total] of [
      ["pending", 24],
      ["banks", 28],
      ["reserves", 27],
      ["batches", 22],
    ])
      assert.equal(v[key].length, Math.min(size, total));
    assert.deepEqual(v.pendingGroupPreview, q1.pendingGroupPreview);
    assert.deepEqual(v.summary, q1.summary);
    assert.deepEqual(v.bankSummary, q1.bankSummary);
  }
  const tail = await overview({ bankPage: 3, pendingPage: 3 });
  assert.equal(tail.banks.length, 8);
  assert.equal(tail.pending.length, 4);
  assert.deepEqual(tail.pendingGroupPreview, q1.pendingGroupPreview);
  console.log("PASS 四列表分页、全队列预览、银行卡明细与统计、状态过滤及明文");
  console.log("PASS 备用金两渠道、日期与搜索、全量汇总、独立分页、凭证标记及明文");
} finally {
  await app.close();
  await prisma.$disconnect();
}
