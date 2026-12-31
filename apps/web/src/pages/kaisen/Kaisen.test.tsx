import { ksConfigSchema } from "@insuredesk/shared";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { callsTo, renderApp, restFetch } from "@/test/renderApp";
import { TEST_ROLES } from "@/test/roles";
import {
  detailPayload,
  listItem,
  refundDetailPayload,
  slaPolicyOptions,
} from "../tickets/detail-pane-fixtures";
import { KsFilter } from "./parts";

it("仅两种归属和四种阶段，切换联动并可清空", () => {
  const change = vi.fn();
  const { rerender } = render(<KsFilter change={change} />);
  const owner = screen.getByLabelText("退费归属") as HTMLSelectElement;
  const phase = screen.getByLabelText("退费阶段") as HTMLSelectElement;
  expect(Array.from(owner.options, (o) => o.text)).toEqual(["全部", "凯森", "非凯森"]);
  expect(Array.from(phase.options, (o) => o.text)).toEqual([
    "全部阶段",
    "待填写信息",
    "待打款",
    "待核实",
    "打款失败",
  ]);
  fireEvent.change(phase, { target: { value: "wait" } });
  expect(change).toHaveBeenLastCalledWith("wait");
  rerender(<KsFilter value="wait" change={change} />);
  expect(owner.value).toBe("ks");
  fireEvent.change(phase, { target: { value: "" } });
  expect(change).toHaveBeenLastCalledWith("ks");
  fireEvent.change(owner, { target: { value: "non_ks" } });
  expect(change).toHaveBeenLastCalledWith("non_ks");
  rerender(<KsFilter value="non_ks" change={change} />);
  expect(phase).toBeDisabled();
  expect(phase.value).toBe("");
  fireEvent.change(owner, { target: { value: "" } });
  expect(change).toHaveBeenLastCalledWith(null);
});
it.each([
  ["/tickets/following", "ticket.myFollowing"],
  ["/tickets", "ticket.list"],
])("%s 按 URL 回显阶段，切换归属后清空", async (path, endpoint) => {
  renderApp({
    path: path + "?ks=verify",
    role: TEST_ROLES.ADMIN,
    trpc: {
      [endpoint]: { items: [], total: 0, page: 1, pageSize: 20 },
      "ticket.creatorOptions": [],
      "ticketKind.filterOptions": [],
      "channel.filterOptions": [],
      "ticketCategory.filterOptions": [],
      "completionStatus.filterOptions": [],
      "sla.options": slaPolicyOptions,
    },
  });
  const owner = await screen.findByLabelText("退费归属");
  const phase = screen.getByLabelText("退费阶段");
  expect(owner).toHaveValue("ks");
  expect(phase).toHaveValue("verify");
  await waitFor(() => expect(callsTo(endpoint).at(-1)?.input).toMatchObject({ ks: "verify" }));
  fireEvent.change(owner, { target: { value: "non_ks" } });
  await waitFor(() => expect(callsTo(endpoint).at(-1)?.input).toMatchObject({ ks: "non_ks" }));
  expect(phase).toBeDisabled();
  fireEvent.change(owner, { target: { value: "" } });
  await waitFor(() => expect(callsTo(endpoint).at(-1)?.input).not.toHaveProperty("ks"));
  expect(phase).toBeEnabled();
});
it("无原生 OA 时仅显示核心设置，直接展示待组批队列", async () => {
  const config = ksConfigSchema.parse({ callback: false, autoOA: false, autoResult: false });
  renderApp({
    path: "/kaisen",
    role: TEST_ROLES.ADMIN,
    trpc: {
      "kaisen.overview": {
        config,
        pending: [],
        pendingCount: 0,
        batches: [],
        count: 0,
        next: null,
      },
      "kaisen.configure": () => config,
      "kaisen.settings": {
        config,
        connected: { native: false, hook: true, details: false },
        logs: [],
      },
    },
  });
  expect(await screen.findByText(/待组批 · 0 笔/)).toBeVisible();
  expect(screen.queryByText(/财务回单|历史单待核实/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "模块设置" }));
  await screen.findByText("自动组批");
  const callback = screen.getByLabelText("结案后回传弘梵");
  expect(callback).not.toBeChecked();
  fireEvent.click(callback);
  fireEvent.click(screen.getByText("保存模块设置"));
  await waitFor(() =>
    expect(callsTo("kaisen.configure")[0]?.input).toMatchObject({ callback: true }),
  );
  expect(screen.queryByText(/模拟|自动提 OA|自动读取结果|财务经办人|协商少退/)).toBeNull();
});
it.each(["hidden", "enable", "manual"] as const)("指定节点自动审批设置 %s", async (mode) => {
  const manual = mode === "manual";
  const config = ksConfigSchema.parse({ autoOA: manual, autoApprove: manual, autoResult: manual });
  renderApp({
    path: "/kaisen",
    role: TEST_ROLES.ADMIN,
    trpc: {
      "kaisen.overview": {
        config,
        pending: [],
        pendingCount: 0,
        batches: [],
        count: 0,
        next: null,
      },
      "kaisen.settings": {
        config,
        connected: { native: true, autoApprove: mode !== "hidden", details: true, hook: false },
        logs: [],
      },
      "kaisen.configure": () => config,
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "模块设置" }));
  const reset = await screen.findByRole("button", { name: "切回人工 OA" });
  if (mode === "hidden") {
    expect(screen.queryByLabelText("指定节点自动审批")).toBeNull();
    return;
  }
  const toggle = screen.getByLabelText("指定节点自动审批");
  expect(toggle).toHaveProperty("checked", manual);
  fireEvent.click(manual ? reset : toggle);
  expect(toggle).toHaveProperty("checked", !manual);
  fireEvent.click(screen.getByText("保存模块设置"));
  await waitFor(() =>
    expect(callsTo("kaisen.configure")[0]?.input).toMatchObject({
      autoApprove: !manual,
      autoOA: false,
      autoResult: false,
      autoBatch: true,
    }),
  );
});
function show(stage: string, lost = 0, reasons = ["三方代为投诉", "首次商户号打款失败"]) {
  renderApp({
    path: "/tickets/t1",
    role: TEST_ROLES.CS_MANAGER,
    trpc: {
      "ticket.list": { items: [listItem()], total: 1, page: 1, pageSize: 20 },
      "ticket.detail": detailPayload({
        kindKey: "refund_exception",
        source: "jb-insurance",
        refundDetail: refundDetailPayload(),
        ksStage: stage,
        status: stage === "paid" ? "processing" : "assigned",
        contactCount: 0,
      }),
      "sla.options": slaPolicyOptions,
      "kaisenReserveReason.options": reasons.map((name, i) => ({ id: String(i), name })),
      "kaisen.detail": {
        record: {
          stage,
          transfers:
            stage === "failed"
              ? [
                  {
                    id: "old",
                    recipient,
                    createdAt: new Date().toISOString(),
                    state: "failed",
                    method: "bank",
                    amount: "1.00",
                  },
                ]
              : [],
          mode: "cash",
        },
        rules: { paused: stage === "paid", intake: true, reserve: true, authorized: true },
        progress: { recent: lost ? "回访 · 失联" : undefined, lost, canClose: lost === 2 },
        canAct: true,
        logs: lost ? [{ event: "回访 · 失联", id: "v", createdAt: new Date().toISOString() }] : [],
      },
      "kaisen.receive": () => ({ id: "t1" }),
    },
  });
}
it("已分配直接申请，无联系字段，银行支行必填且口径只读", async () => {
  show("collect");
  fireEvent.click(await screen.findByRole("button", { name: "填写打款信息" }));
  expect(screen.queryByLabelText(/本次.*联系记录/)).toBeNull();
  expect(screen.getByRole("option", { name: "商户号代打款 · 本人银行卡" })).toBeInTheDocument();
  expect(screen.getByLabelText("本人银行卡号")).toBeRequired();
  expect(screen.getByRole("dialog")).not.toHaveTextContent(/新(?:银行)?卡/);
  expect(screen.getByLabelText("开户支行")).toBeRequired();
  expect(screen.getByText("（需填写银行全称）")).toBeVisible();
  expect(screen.getByText("（填写银行APP中查询到的XX支行）")).toBeVisible();
  expect(screen.getByPlaceholderText("例如：中国建设银行")).toBeRequired();
  expect(screen.getByPlaceholderText("例如：北京中关村支行")).toBeRequired();
  for (const value of ["wechat", "alipay"]) {
    fireEvent.change(screen.getByLabelText("付款方式"), { target: { value } });
    expect(screen.queryByLabelText("开户支行")).toBeNull();
    await screen.findByRole("option", { name: "三方代为投诉" });
    const reason = screen.getByLabelText("改用备用金原因");
    expect(reason).toBeRequired();
    expect(reason).toHaveValue("");
    fireEvent.change(reason, { target: { value: "三方代为投诉" } });
    expect(screen.queryByLabelText("开户行")).toBeNull();
  }
  const amount = screen.getByLabelText("本次实退金额");
  fireEvent.change(amount, { target: { value: "0.01" } });
  expect(screen.getByLabelText("少退原因")).toBeRequired();
  expect(document.querySelector("select[name=mode]")).toBeNull();
});
it("暂停时允许确认到账，第一次失联不可结案", async () => {
  show("paid", 1);
  expect(await screen.findByText("已记录失联 1/2 次")).toBeVisible();
  expect(screen.queryByRole("button", { name: "已打款多次失联" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "记录回访" }));
  expect(screen.getByRole("dialog")).not.toHaveAttribute("aria-describedby");
  expect(screen.queryByText(/本次计入实际跟进/)).toBeNull();
  fireEvent.change(screen.getByLabelText("联系说明"), { target: { value: "已到账" } });
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  try {
    const btn = screen.getByRole("button", { name: "确认到账并直接结案" });
    fireEvent.click(btn);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("当前未开启弘梵回传"));
    expect(callsTo("kaisen.receive")).toHaveLength(0);
    fireEvent.click(btn);
    await waitFor(() =>
      expect(callsTo("kaisen.receive")[0]?.input).toEqual({ id: "t1", note: "已到账" }),
    );
  } finally {
    confirm.mockRestore();
  }
});
it("连续两次失联后亮起结案按钮", async () => {
  show("paid", 2);
  expect(await screen.findByRole("button", { name: "已打款多次失联" })).toBeEnabled();
});

function batchScreen(state: string, granted: boolean) {
  renderApp({
    path: "/kaisen?batch=qa",
    role: granted
      ? {
          name: "运营",
          permissions: [
            ...TEST_ROLES.ADMIN.permissions,
            "payout.reveal",
            "payout.export",
            "payout.proof",
          ],
        }
      : TEST_ROLES.ADMIN,
    trpc: {
      "kaisen.batch": {
        batch: {
          id: "qa",
          state,
          createdAt: new Date().toISOString(),
          connector: state === "draft" ? null : "feishu",
          count: 1,
          total: "1.00",
        },
        items: [
          {
            id: "txn",
            ticketId: "ticket",
            workOrder: "WO-1",
            holder: recipient.name,
            ...recipient,
            state: "paid",
            amount: "1.00",
          },
        ],
        logs: [],
      },
      "kaisen.settings": {
        config: ksConfigSchema.parse({ autoOA: false }),
        connected: { native: true, details: true },
        logs: [],
      },
      "kaisen.sendOA": () => ({ ok: true }),
    },
  });
}
it("关闭自动提报仍能手动双文件提交，需二次确认", async () => {
  batchScreen("draft", true);
  const btn = await screen.findByRole("button", { name: "提交飞书 OA" });
  for (const name of ["导出招行模板", "导出保单明细", "导出回填模板"])
    expect(screen.getByRole("button", { name })).toBeEnabled();
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  try {
    fireEvent.click(btn);
    expect(callsTo("kaisen.sendOA")).toHaveLength(0);
    fireEvent.click(btn);
    await waitFor(() => expect(callsTo("kaisen.sendOA")[0]?.input).toBe("qa"));
  } finally {
    confirm.mockRestore();
  }
});
it("无明文权限不显示飞书提报和银行文件", async () => {
  batchScreen("draft", false);
  await screen.findByText("解散批次");
  expect(screen.queryByText("显示明文")).toBeNull();
  expect(
    screen.queryByRole("button", { name: /提交飞书 OA|导出招行模板|导出保单明细/ }),
  ).toBeNull();
});
it("审批通过可选择 PDF 上传或拉取评论", async () => {
  batchScreen("approved", true);
  fireEvent.click(await screen.findByRole("button", { name: /上传回单 PDF/ }));
  expect(screen.getByRole("button", { name: "拉取 OA 评论回单" })).toBeVisible();
  expect(document.querySelector('input[accept="application/pdf"]')).toBeTruthy();
});

it("汇总按上海日期回显，快捷和自定义日期、关键字均重置页码", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-29T16:30:00Z"));
  try {
    const summary = {
      batchCount: 21,
      batchTransferCount: 32,
      batchTotalCents: 123456,
      paidCount: 3,
      paidCents: 30001,
      bankPaidCount: 2,
      bankPaidCents: 20000,
      reservePaidCount: 1,
      reservePaidCents: 10001,
      pendingCount: 4,
      pendingCents: 15,
      issueCount: 2,
      issueCents: 33,
    };
    renderApp({
      path: "/kaisen?from=2026-11-01&to=2026-11-03",
      role: TEST_ROLES.ADMIN,
      trpc: {
        "kaisen.overview": {
          batches: [],
          count: 21,
          pending: [],
          pendingCount: 0,
          next: null,
          config: ksConfigSchema.parse({}),
          summary,
        },
      },
    });
    const start = await screen.findByLabelText("开始日期"),
      end = screen.getByLabelText("结束日期");
    const last = () => callsTo("kaisen.overview").at(-1)?.input;
    const expectRange = async (from: string, to: string) => {
      await waitFor(() => expect(last()).toMatchObject({ page: 1, from, to }));
      expect(start).toHaveValue(from);
      expect(end).toHaveValue(to);
    };
    await expectRange("2026-11-01", "2026-11-03");
    const cards = within(await screen.findByRole("region", { name: "金额汇总" }));
    expect(cards.getAllByRole("heading").map((el) => el.textContent)).toEqual([
      "已实付总金额",
      "银行卡已实付",
      "备用金已实付",
      "总的在途打款",
    ]);
    for (const label of [
      "¥ 300.01",
      "¥ 200.00",
      "¥ 100.01",
      "¥ 0.15",
      "银行卡 + 备用金已实付合计",
      "银行卡通道已实付",
      "微信 + 支付宝已实付",
      "待组批与已入批待打款合计",
    ])
      expect(cards.getByText(label)).toBeVisible();
    expect(cards.queryByText("申请总额")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    await waitFor(() => expect(last()).toMatchObject({ page: 2 }));
    fireEvent.click(screen.getByRole("button", { name: "今天" }));
    await expectRange("2026-12-30", "2026-12-30");
    fireEvent.click(screen.getByRole("button", { name: "近 7 天" }));
    await expectRange("2026-12-24", "2026-12-30");
    fireEvent.click(screen.getByRole("button", { name: "本月" }));
    await expectRange("2026-12-01", "2026-12-30");
    fireEvent.change(start, { target: { value: "2026-12-02" } });
    fireEvent.change(end, { target: { value: "2026-12-21" } });
    await expectRange("2026-12-02", "2026-12-21");
    fireEvent.click(await screen.findByRole("button", { name: "下一页" }));
    await waitFor(() => expect(last()).toMatchObject({ page: 2 }));
    fireEvent.change(screen.getByLabelText("搜索批次"), { target: { value: "ABC" } });
    await waitFor(() => expect(last()).toMatchObject({ page: 1, q: "ABC" }));
    fireEvent.click(screen.getByRole("button", { name: "清空日期" }));
    await waitFor(() =>
      expect(last()).toEqual({
        q: "ABC",
        bankQ: "",
        reserveQ: "",
        page: 1,
        pageSize: 10,
        pendingPage: 1,
        pendingPageSize: 10,
        bankPage: 1,
        bankPageSize: 10,
        bankState: "",
        reservePage: 1,
        reservePageSize: 10,
        reserveMethod: "",
      }),
    );
    expect(start).toHaveValue("");
    expect(end).toHaveValue("");
  } finally {
    vi.useRealTimers();
  }
});

function showReserves(proof = false, all = false) {
  const reserveSummary = {
    totalCount: 25,
    totalCents: 123456,
    paidCount: 2,
    paidCents: 5010,
    waitingCount: 22,
    waitingCents: 118345,
    issueCount: 1,
    issueCents: 101,
    wechatCount: 21,
    wechatCents: 121456,
    wechatPaidCount: 1,
    wechatPaidCents: 4010,
    alipayCount: 4,
    alipayCents: 2000,
    alipayPaidCount: 1,
    alipayPaidCents: 1000,
  };
  const item = {
    id: "transfer-1",
    ticketId: "ticket-1",
    workOrderNumber: "WO-TEST",
    holderName: "测试人",
    policyNo: "P-TEST",
    method: "wechat",
    account: "mock-wallet",
    bank: "",
    branch: "",
    state: "paid",
    cents: 4010,
    createdAt: "2026-12-30T15:00:00Z",
    paidAt: "2026-12-30T16:01:00Z",
    changeReason: "客户选择",
    amountReason: "协商",
    resultNote: "已处理",
    hasProof: true,
  };
  renderApp({
    path: "/kaisen",
    role: proof
      ? {
          name: "运营",
          permissions: [...TEST_ROLES.ADMIN.permissions, "payout.proof"],
        }
      : TEST_ROLES.ADMIN,
    trpc: {
      "kaisen.overview": (arg: unknown) => {
        const { reserveMethod, bankQ, reserveQ } = arg as {
          reserveMethod: string;
          bankQ: string;
          reserveQ: string;
        };
        return {
          batches: [],
          count: 21,
          pending: all
            ? [
                {
                  ...item,
                  ...recipient,
                  holderName: recipient.name,
                  id: "wait",
                  workOrderNumber: "WO-2",
                },
              ]
            : [],
          pendingCount: all ? 24 : 0,
          pendingGroupPreview: { count: 15, cents: 12345 },
          config: ksConfigSchema.parse({ batchSize: 15 }),
          bankSummary: all
            ? {
                totalCount: 28,
                totalCents: 7000,
                paidCount: 2,
                paidCents: 4000,
                waitingCount: 24,
                waitingCents: 1500,
                batchedCount: 1,
                batchedCents: 500,
                issueCount: 1,
                issueCents: 1000,
              }
            : undefined,
          bankCount: bankQ === "miss" ? 0 : bankQ ? 1 : 28,
          banks:
            bankQ === "miss"
              ? []
              : [
                  {
                    ...item,
                    id: "bank",
                    method: "bank",
                    ...recipient,
                    holderName: recipient.name,
                    batchId: "batch123-123",
                    oaNo: "QA-OA",
                    changeReason: null,
                  },
                ],
          reserveSummary,
          reserveCount:
            reserveQ === "miss"
              ? 0
              : reserveQ
                ? 1
                : reserveMethod === "alipay"
                  ? 4
                  : reserveMethod === "wechat"
                    ? 21
                    : 25,
          reserves:
            reserveQ === "miss"
              ? []
              : reserveMethod === "alipay"
                ? [
                    {
                      ...item,
                      id: "transfer-2",
                      method: "alipay",
                      workOrderNumber: "WO-ALI",
                      hasProof: false,
                      state: "waiting",
                      paidAt: null,
                    },
                  ]
                : [item],
        };
      },
    },
  });
}
it("备用金摘要不受方式和分页影响，无授权不显示查看凭证", async () => {
  showReserves();
  const section = within(await screen.findByRole("region", { name: "备用金打款明细" }));
  expect(section.queryByText("显示明文")).toBeNull();
  expect(section.getByText("¥ 1,234.56")).toBeVisible();
  expect(section.getByText("已付 2 笔 · ¥ 50.10")).toBeVisible();
  expect(section.getByText("已付 1 笔 · ¥ 40.10")).toBeVisible();
  expect(section.getByText("已付 1 笔 · ¥ 10.00")).toBeVisible();
  expect(section.getByRole("link", { name: "WO-TEST" })).toHaveAttribute(
    "href",
    "/tickets/ticket-1",
  );
  for (const label of [
    "测试人",
    "P-TEST",
    "mock-wallet",
    "客户选择 · 协商 · 已处理",
    "打款 2026-12-31 00:01",
  ])
    expect(section.getByText(label)).toBeVisible();
  expect(section.queryByRole("button", { name: "查看凭证" })).toBeNull();
  const last = () => callsTo("kaisen.overview").at(-1)?.input;
  const click = (name: string) => fireEvent.click(section.getByRole("button", { name }));
  fireEvent.click(screen.getAllByRole("button", { name: "下一页" })[0] as HTMLElement);
  await waitFor(() => expect(last()).toMatchObject({ page: 2, reservePage: 1 }));
  click("下一页");
  await waitFor(() => expect(last()).toMatchObject({ page: 2, reservePage: 2 }));
  click("支付宝");
  await waitFor(() =>
    expect(last()).toMatchObject({ page: 2, reservePage: 1, reserveMethod: "alipay" }),
  );
  expect(await section.findByText("WO-ALI")).toBeVisible();
  expect(section.getByText("申请 2026-12-30 23:00")).toBeVisible();
  expect(section.getByText("¥ 1,234.56")).toBeVisible();
  click("微信");
  await waitFor(() =>
    expect(last()).toMatchObject({ page: 2, reservePage: 1, reserveMethod: "wechat" }),
  );
  click("下一页");
  await waitFor(() => expect(last()).toMatchObject({ reservePage: 2 }));
  fireEvent.change(screen.getByLabelText("开始日期"), { target: { value: "2026-12-29" } });
  await waitFor(() =>
    expect(last()).toMatchObject({
      page: 1,
      reservePage: 1,
      reserveMethod: "wechat",
      from: "2026-12-29",
    }),
  );
  click("下一页");
  await waitFor(() => expect(last()).toMatchObject({ reservePage: 2 }));
  fireEvent.change(screen.getByLabelText("搜索批次"), { target: { value: "测试人" } });
  await waitFor(() => expect(last()).toMatchObject({ page: 1, reservePage: 1, q: "测试人" }));
});
it("有权限且有凭证时使用原受控查看入口", async () => {
  showReserves(true);
  fireEvent.click(await screen.findByRole("button", { name: "查看凭证" }));
  expect(screen.getByAltText("本笔付款凭证")).toHaveAttribute(
    "src",
    "/api/kaisen/proofs/transfer-1",
  );
});

const oaFixture = (status: string, name = "张三") => ({
  id: "oa-" + status + (name || "fallback"),
  state: status === "REJECTED" ? "rejected" : "submitted",
  connector: "feishu",
  oaNo: "instance-" + status,
  createdAt: "2026-12-31T01:00:00Z",
  lastSync: "2026-12-31T02:00:00Z",
  count: 1,
  total: "15.20",
  transfers: [],
  oaProgress: {
    serialNumber: status === "PENDING" && name ? "209901010001" : "",
    status,
    pending: status === "PENDING" ? [{ nodeName: "付款复核", name, openId: "test" }] : [],
    rejected:
      status === "REJECTED"
        ? { nodeName: "付款复核", name, comment: "金额有误", time: "2026-12-31T02:00:00Z" }
        : null,
    timeline: [
      { type: "START", name: "李四", nodeName: "申请", time: "2026-12-31T01:00:00Z" },
      {
        type: "PASS",
        nodeName: "主管审核",
        name: "王五",
        comment: "已核实",
        time: "2026-12-31T01:30:00Z",
      },
    ],
    syncedAt: "2026-12-31T02:00:00Z",
  },
});
it("飞书列表优先显示单号，姓名不可用时仍展示节点，驳回展示原因", async () => {
  const batches = [
    oaFixture("PENDING"),
    oaFixture("PENDING", ""),
    oaFixture("APPROVED"),
    oaFixture("REJECTED"),
    oaFixture("CANCELED"),
  ];
  renderApp({
    path: "/kaisen",
    role: TEST_ROLES.ADMIN,
    trpc: {
      "kaisen.overview": {
        batches,
        count: 5,
        config: ksConfigSchema.parse({}),
        pending: [],
        pendingCount: 0,
      },
    },
  });
  expect(await screen.findByText("209901010001")).toBeVisible();
  for (const text of [
    "待 张三 审批（付款复核）",
    "付款复核 审批中",
    "飞书已通过",
    "已驳回 · 张三：金额有误",
    "飞书已撤回",
    "instance-REJECTED",
  ])
    expect(screen.getByText(text)).toBeVisible();
});
it.each(["PENDING", "REJECTED"])(
  "飞书批次详情 %s 展示进度和时间线，关闭自动提单仍可刷新",
  async (status) => {
    const batch = oaFixture(status);
    renderApp({
      path: "/kaisen?batch=" + batch.id,
      role: TEST_ROLES.ADMIN,
      trpc: {
        "kaisen.batch": { batch, items: [], logs: [] },
        "kaisen.settings": {
          connected: { native: true },
          config: ksConfigSchema.parse({ autoOA: false, autoResult: false }),
        },
        "kaisen.sync": () => ({ ok: true }),
      },
    });
    const panel = within(await screen.findByRole("region", { name: "飞书审批进度" }));
    expect(panel.getByText(/上次同步/)).toBeVisible();
    expect(panel.getByText("发起")).toBeVisible();
    expect(panel.getByText("通过").parentElement).toHaveTextContent("主管审核 · 王五 · 已核实");
    if (status === "PENDING") {
      expect(panel.getByText("209901010001")).toBeVisible();
      expect(panel.getAllByText("待 张三 审批（付款复核）").length).toBeGreaterThan(0);
    } else expect(panel.getByText("已驳回 · 张三：金额有误")).toBeVisible();
    fireEvent.click(await panel.findByRole("button", { name: "同步 OA" }));
    await waitFor(() => expect(callsTo("kaisen.sync")[0]?.input).toBe(batch.id));
  },
);

it("银行卡失败默认选首次失败，允许修改", async () => {
  show("failed");
  fireEvent.click(await screen.findByRole("button", { name: "追加备用金退款" }));
  await screen.findByRole("option", { name: "首次商户号打款失败" });
  const reason = screen.getByLabelText("改用备用金原因");
  expect(reason).toHaveValue("首次商户号打款失败");
  fireEvent.change(reason, { target: { value: "三方代为投诉" } });
  expect(reason).toHaveValue("三方代为投诉");
});
it("无启用原因时提示管理员并禁止提交", async () => {
  show("failed", 0, []);
  fireEvent.click(await screen.findByRole("button", { name: "追加备用金退款" }));
  expect(await screen.findByText(/暂无可用原因/)).toBeVisible();
  expect(screen.getByRole("button", { name: "提交申请" })).toBeDisabled();
});

const recipient = {
  name: "模拟收款人",
  account: "0000000000005555",
  bank: "模拟行",
  branch: "模拟支行",
};
async function direct(container: HTMLElement, wallet = false) {
  const root = within(container);
  expect(await root.findByText(wallet ? "mock-wallet" : recipient.account)).toHaveClass(
    "font-mono",
    "select-all",
  );
  expect(root.getByText(wallet ? "测试人" : recipient.name)).toBeVisible();
  if (!wallet) expect(root.getByText(/模拟行.*模拟支行/)).toBeVisible();
  expect(container).not.toHaveTextContent(/显示明文|脱敏显示|••••|[张测]\*\*/);
  expect(restFetch).not.toHaveBeenCalled();
}
it("已付批次直接显示完整账号，筛选后保持", async () => {
  batchScreen("draft", false);
  await direct(document.body);
  fireEvent.change(screen.getByLabelText("查找明细"), { target: { value: "WO" } });
  await direct(document.body);
});
it("责任客服直接核对失败记录", async () => {
  show("failed");
  await direct(document.body);
});
it("待组批独立展开，翻页保持明文且手动预览取全队列", async () => {
  showReserves(true, true);
  const queue = await screen.findByRole("region", { name: "待组批" });
  expect(queue.closest("details")).toBeNull();
  const q = within(queue);
  expect(q.getByText("待组批 · 24 笔")).toBeVisible();
  expect(q.getByRole("link", { name: "WO-2" })).toHaveAttribute("href", "/tickets/ticket-1");
  await direct(queue);
  expect(q.getByText(/模拟支行/)).toBeVisible();
  fireEvent.click(q.getByText("下一页"));
  await waitFor(() =>
    expect(callsTo("kaisen.overview").at(-1)?.input).toMatchObject({ pendingPage: 2 }),
  );
  expect(q.getByText(recipient.account)).toBeVisible();
  fireEvent.change(screen.getByLabelText("搜索批次"), { target: { value: "订单" } });
  await waitFor(() =>
    expect(callsTo("kaisen.overview").at(-1)?.input).toMatchObject({
      pendingPage: 2,
      bankPage: 1,
      page: 1,
      reservePage: 1,
      q: "订单",
    }),
  );
  const button = q.getByText("手动提前组批");
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  expect(await screen.findByText(/当前预计 15 笔，合计 ¥ 123.45/)).toBeVisible();
});
it("银行卡分类只改变明细，支持明文核对、跳批次和凭证灯箱", async () => {
  showReserves(true, true);
  const section = await screen.findByRole("region", { name: "银行卡打款明细" });
  const bank = within(section);
  for (const label of [
    "全部银行卡 · 28 笔",
    "已付 2 笔 · ¥ 40.00",
    "待组批 · 24 笔",
    "已入批待打款 · 1 笔",
    "失败 / 待核实 · 1 笔",
  ])
    expect(bank.getByText(label)).toBeVisible();
  expect(bank.getByRole("link", { name: /QA-OA/ })).toHaveAttribute(
    "href",
    "/kaisen?batch=batch123-123",
  );
  await direct(section);
  expect(bank.getByText(/模拟支行/)).toBeVisible();
  for (const [name, bankState] of [
    ["在途待打款", "pending"],
    ["失败 / 待核实", "issue"],
    ["已实付", "paid"],
    ["全部", ""],
  ] as const) {
    fireEvent.click(bank.getByRole("button", { name }));
    await waitFor(() =>
      expect(callsTo("kaisen.overview").at(-1)?.input).toMatchObject({ bankState, bankPage: 1 }),
    );
    expect(bank.getByText(recipient.account)).toBeVisible();
    expect(bank.getByText("全部银行卡 · 28 笔")).toBeVisible();
  }
  fireEvent.click(bank.getByText("查看凭证"));
  await direct(screen.getByRole("dialog"));
  fireEvent.click(screen.getByAltText("本笔付款凭证"));
  expect(screen.getByRole("dialog", { name: "本笔付款凭证放大查看" })).toBeVisible();
});
it.each([
  ["待组批", "pendingPage", "wait"],
  ["批次记录", "page", ""],
  ["银行卡打款明细", "bankPage", "bank"],
  ["备用金打款明细", "reservePage", "transfer-1"],
])("%s 独立翻页、调整条数重置页码并保留明文", async (title, key, id) => {
  showReserves(true, true);
  const region = await screen.findByRole("region", { name: title });
  const section = within(region);
  const size = section.getByLabelText(title + "每页条数");
  expect(size).toHaveValue("10");
  const last = () => callsTo("kaisen.overview").at(-1)?.input;
  expect(last()).toMatchObject({
    pageSize: 10,
    pendingPageSize: 10,
    bankPageSize: 10,
    reservePageSize: 10,
  });
  fireEvent.click(section.getByText("下一页"));
  await waitFor(() => expect(last()).toMatchObject({ [key]: 2 }));
  if (id) await direct(region, id === "transfer-1");
  for (const n of [20, 50, 100, 10]) {
    fireEvent.change(size, { target: { value: String(n) } });
    await waitFor(() => expect(last()).toMatchObject({ [key]: 1, [key + "Size"]: n }));
    if (id)
      expect(
        section.getByText(id === "transfer-1" ? "mock-wallet" : recipient.account),
      ).toBeVisible();
  }
});
it("备用金翻页保持明文，凭证支持内联核对、灯箱缩放、单层关闭", async () => {
  showReserves(true);
  const table = await screen.findByRole("region", { name: "备用金打款明细" });
  await direct(table, true);
  fireEvent.click(within(table).getByText("下一页"));
  await direct(table, true);
  fireEvent.click(await within(table).findByText("查看凭证"));
  const dialog = screen.getByRole("dialog");
  await direct(dialog, true);
  fireEvent.click(screen.getByAltText("本笔付款凭证"));
  const zoom = within(screen.getByRole("dialog", { name: "本笔付款凭证放大查看" }));
  fireEvent.click(zoom.getByText("放大 (+)"));
  expect(zoom.getByText("100%")).toBeVisible();
  fireEvent.click(zoom.getByText("放大 (+)"));
  expect(zoom.getByText("150%")).toBeVisible();
  fireEvent.click(zoom.getByRole("button", { name: "适应窗口" }));
  expect(zoom.getByText("缩小 (-)")).toBeDisabled();
  fireEvent.click(zoom.getByAltText("本笔付款凭证大图"));
  expect(zoom.getByText("200%")).toBeVisible();
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(screen.queryByAltText("本笔付款凭证大图")).toBeNull());
  expect(dialog).toBeVisible();
  fireEvent.click(screen.getByAltText("本笔付款凭证"));
  fireEvent.click(screen.getByRole("button", { name: "关闭" }));
  expect(dialog).toBeVisible();
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("银行卡与备用金独立搜索、保留明文、重置各自页码且保留统计和全局条件", async () => {
  showReserves(true, true);
  const bank = await screen.findByRole("region", { name: "银行卡打款明细" });
  const reserve = screen.getByRole("region", { name: "备用金打款明细" });
  const last = () => callsTo("kaisen.overview").at(-1)?.input;
  const enter = (name: string, value: string) =>
    fireEvent.change(screen.getByLabelText(name), { target: { value } });
  enter("开始日期", "2025-02-28");
  enter("搜索批次", "SIM");
  await waitFor(() => expect(last()).toMatchObject({ q: "SIM", from: "2025-02-28" }));
  fireEvent.click(within(reserve).getByText("下一页"));
  fireEvent.click(within(bank).getByText("下一页"));
  await waitFor(() => expect(last()).toMatchObject({ bankPage: 2, reservePage: 2 }));
  await direct(bank);
  for (const bankQ of ["WO-TEST", "P-TEST", "测试人", "QA-OA"]) {
    enter("搜索银行卡打款明细", bankQ);
    await waitFor(() =>
      expect(last()).toMatchObject({ bankQ, reserveQ: "", bankPage: 1, reservePage: 2 }),
    );
    expect(within(bank).getByText(recipient.account)).toBeVisible();
  }
  expect(await within(bank).findByText(/共 1 条/)).toBeVisible();
  await direct(reserve, true);
  for (const reserveQ of ["WO-TEST", "P-TEST", "测试人", "客户选择"]) {
    enter("搜索备用金打款明细", reserveQ);
    await waitFor(() =>
      expect(last()).toMatchObject({
        bankQ: "QA-OA",
        reserveQ,
        reservePage: 1,
        q: "SIM",
        from: "2025-02-28",
      }),
    );
    expect(within(reserve).getByText("mock-wallet")).toBeVisible();
  }
  expect(await within(reserve).findByText(/共 1 条/)).toBeVisible();
  enter("搜索银行卡打款明细", "miss");
  expect(await within(bank).findByText("无匹配的银行卡记录")).toBeVisible();
  expect(within(reserve).getByText("WO-TEST")).toBeVisible();
  enter("搜索备用金打款明细", "miss");
  expect(await within(reserve).findByText("无匹配的备用金记录")).toBeVisible();
  expect(within(bank).getByText("全部银行卡 · 28 笔")).toBeVisible();
  expect(within(reserve).getByText("全部备用金 · 25 笔")).toBeVisible();
});
