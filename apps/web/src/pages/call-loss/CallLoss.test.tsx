import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { callsTo, renderApp } from "@/test/renderApp";
import { PermissionChecklist } from "../roles/PermissionChecklist";
import { detailPayload } from "../tickets/detail-pane-fixtures";

const role = { name: "测试", permissions: [] };
const items = [0, 1, 2, 3].map((level) => ({
  id: "id" + level,
  workOrderNumber: "CASE" + level,
  displayStatus: "assigned",
  status: "assigned",
  source: "call_loss",
  callLoss: { level, pendingCount: level },
}));
const data = { items, total: 4, page: 1, pageSize: 20 };
it("denies settings without explicit access", async () => {
  renderApp({ path: "/call-loss/settings", role });
  expect(await screen.findByText("你没有访问该页面的权限")).toBeInTheDocument();
  expect(callsTo("callLoss.getConfig")).toHaveLength(0);
});
it("offers explicit call loss permission", () => {
  const onChange = vi.fn();
  render(<PermissionChecklist value={[]} onChange={onChange} />);
  fireEvent.click(screen.getByRole("checkbox", { name: /管理呼损配置和线路/ }));
  expect(onChange).toHaveBeenCalledWith(["call_loss.manage"]);
});
it("loads personal queue without grants and colors four levels", async () => {
  renderApp({ path: "/tickets/following", role, trpc: { "ticket.myFollowing": data } });
  await screen.findByText("CASE3");
  ["#ffffff", "#dcfce7", "#fef9c3", "#fee2e2"].forEach((backgroundColor, i) => {
    expect(screen.getByText("CASE" + i).closest("tr")).toHaveStyle({ backgroundColor });
  });
  expect(callsTo("ticket.list")).toHaveLength(0);
});
it("does not color the regular list", async () => {
  renderApp({
    path: "/tickets",
    role: { name: "查看", permissions: ["ticket.view"] },
    trpc: { "ticket.list": data },
  });
  expect((await screen.findByText("CASE3")).closest("tr")?.style.backgroundColor).toBe("");
});
it("shows badge, number and reminder bubble", async () => {
  renderApp({
    path: "/tickets/following/t1",
    role: { name: "查看", permissions: ["ticket.view"] },
    trpc: {
      "ticket.myFollowing": data,
      "ticket.detail": detailPayload({
        source: "call_loss",
        kindKey: "call_loss",
        callLoss: { level: 3, pendingCount: 5, calledNumberDisplay: "4000001111" },
        processLogs: [
          {
            id: "log",
            operatorName: "系统",
            action: "call_loss_reminder",
            remark: "再次进线提醒",
            at: new Date().toISOString(),
          },
        ],
      }),
    },
  });
  expect(await screen.findByText("待跟进呼损 5 次")).toBeInTheDocument();
  expect(screen.getByText("4000001111")).toBeInTheDocument();
  expect(screen.getByText("再次进线提醒")).toBeInTheDocument();
});
it("renders settings, 30 points and saves complementary weights", async () => {
  const config = {
    version: 7,
    masterEnabled: true,
    scheduleStart: null,
    scheduleEnd: null,
    enabledEndStatuses: [],
    emptyAgentAsLoss: false,
    shenghuaEnabled: false,
    chunkeEnabled: false,
    shenghuaManagerId: null,
    chunkeManagerId: null,
    shenghuaWeight: 50,
    chunkeWeight: 50,
  };
  renderApp({
    path: "/call-loss/settings",
    role: { name: "配置", permissions: ["call_loss.manage"] },
    trpc: {
      "callLoss.getConfig": config,
      "callLoss.overview": { todayCount: 2, enabledLines: 1, unassigned: 1 },
      "callLoss.managerOptions": [],
      "callLoss.recentPushes": [],
      "callLoss.listLines": [
        {
          directedSite: null,
          calledNumberRaw: "0086400000",
          calledNumberDisplay: "400000",
          skillGroups: ["test"],
          enabled: true,
          lastPushAt: new Date().toISOString(),
        },
      ],
      "callLoss.getLineTrend": {
        points: Array.from({ length: 30 }, (_, i) => ({
          date: "2026-11-" + String(i + 1).padStart(2, "0"),
          count: i,
        })),
        today: 29,
        total: 435,
        dailyAverage: 14.5,
        peak: 29,
      },
      "callLoss.updateConfig": { ...config, version: 8 },
    },
  });
  fireEvent.click(await screen.findByText("查看曲线"));
  expect(
    (await screen.findByRole("img", { name: "每日呼损量折线图" })).querySelectorAll("circle"),
  ).toHaveLength(30);
  expect(screen.getByRole("dialog")).toHaveTextContent("已启用");
  fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByRole("img", { name: "每日呼损量折线图" })).toBeNull();
  fireEvent.click(screen.getByText("400000"));
  fireEvent.click(await screen.findByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByText("查看曲线"));
  await screen.findByRole("dialog");
  await waitFor(() => {
    const overlay = document.querySelector("[data-slot=dialog-overlay]");
    if (overlay) {
      fireEvent.pointerDown(overlay, { button: 0, pointerType: "mouse" });
      fireEvent.pointerUp(overlay);
      fireEvent.click(overlay);
    }
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  expect(screen.getByText(/不限结束状态/)).toBeInTheDocument();
  expect(screen.getByText("新号码自动出现，默认关闭；需要推送的请手动开启")).toBeInTheDocument();
  const labels = [
    "IVR期间用户放弃",
    "IVR全自动结束(无人工介入)",
    "客户端错误",
    "排队时用户放弃",
    "无座席在线",
    "振铃时用户放弃",
  ];
  for (const name of labels) expect(screen.getByRole("checkbox", { name })).toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: "正常通话" })).not.toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: "ok" })).not.toBeInTheDocument();
  expect(screen.getAllByRole("checkbox").map((box) => box.closest("label")?.textContent)).toEqual([
    ...labels,
    "客服账号为空也视为呼损",
  ]);
  fireEvent.click(screen.getByRole("checkbox", { name: "排队时用户放弃" }));
  expect(screen.getByText(/按指定状态筛选/)).toBeInTheDocument();
  fireEvent.click(screen.getByText("改为不限"));
  expect(screen.getByText(/不限结束状态/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("盛华比例"), { target: { value: "67" } });
  expect(screen.getByLabelText("春客比例")).toHaveValue(33);
  fireEvent.click(screen.getByText("保存分配"));
  await waitFor(() =>
    expect(callsTo("callLoss.updateConfig")[0]?.input).toMatchObject({
      expectedVersion: 7,
      shenghuaWeight: 67,
      chunkeWeight: 33,
    }),
  );
});
it("reuses the comment UUID on retry and refreshes the badge and queue", async () => {
  let n = 0;
  renderApp({
    path: "/tickets/following/t1",
    role: { name: "跟进", permissions: ["ticket.view", "ticket.process"] },
    trpc: {
      "ticket.myFollowing": data,
      "ticket.detail": () =>
        detailPayload({
          source: "call_loss",
          kindKey: "call_loss",
          callLoss: {
            pendingCount: n < 2 ? 5 : 2,
            level: n < 2 ? 3 : 2,
            calledNumberDisplay: "400000",
          },
        }),
      "ticket.addComment": () => {
        if (++n === 1) throw new Error("重试测试");
        return { workOrderNumber: "WO1", contactCount: 1 };
      },
    },
  });
  const input = await screen.findByLabelText("跟进备注");
  fireEvent.change(input, { target: { value: "跟进记录" } });
  fireEvent.click(screen.getByText("提交跟进"));
  await screen.findByText("重试测试");
  fireEvent.click(screen.getByText("提交跟进"));
  await screen.findByText("待跟进呼损 2 次");
  await waitFor(() => expect(callsTo("ticket.myFollowing").length).toBeGreaterThan(1));
  const ids = callsTo("ticket.addComment").map(
    (c) => (c.input as { clientMutationId: string }).clientMutationId,
  );
  expect(ids).toHaveLength(2);
  expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
  expect(ids[0]).toEqual(ids[1]);
});

it("绑定、切换、移出时两表互斥且数量同步，定向线路支持启停和曲线", async () => {
  const raw = "00864009876";
  let target: string | null = null;
  let enabled = true;
  renderApp({
    path: "/call-loss/settings",
    role: { name: "管理", permissions: ["call_loss.manage"] },
    trpc: {
      "callLoss.getConfig": {
        version: 1,
        masterEnabled: true,
        enabledEndStatuses: [],
        emptyAgentAsLoss: false,
        shenghuaEnabled: true,
        chunkeEnabled: true,
        shenghuaWeight: 50,
        chunkeWeight: 50,
        shenghuaManagerId: "a",
        chunkeManagerId: "b",
      },
      "callLoss.managerOptions": [
        { id: "a", name: "主管甲", eligible: true },
        { id: "b", name: "主管乙", eligible: true },
      ],
      "callLoss.recentPushes": [],
      "callLoss.listLines": () => [
        {
          calledNumberRaw: raw,
          calledNumberDisplay: "4009876",
          skillGroups: ["测试技能组"],
          enabled,
          directedSite: target,
          todayCount: 3,
          last30DaysCount: 9,
          lastPushAt: new Date().toISOString(),
        },
      ],
      "callLoss.toggleLine": (input: { enabled: boolean }) => {
        enabled = input.enabled;
        return input;
      },
      "callLoss.getLineTrend": {
        points: Array.from({ length: 30 }, (_, i) => ({
          date: "2026-11-" + String(i + 1).padStart(2, "0"),
          count: i,
        })),
        today: 3,
        total: 9,
        dailyAverage: 0.3,
        peak: 3,
      },
      "callLoss.setLineDirectedSite": (input: { directedSite: string | null }) => {
        target = input.directedSite;
        return input;
      },
    },
  });
  const card = within(await screen.findByRole("region", { name: "职场定向推送线路" }));
  const publicCard = within(screen.getByRole("heading", { name: /^线路/ }).closest("section")!);
  const counts = (n: number) => {
    expect(card.getByRole("heading")).toHaveTextContent("职场定向推送线路" + n + " 条");
    expect(publicCard.getByRole("heading")).toHaveTextContent("线路" + (1 - n) + " 条");
  };
  await publicCard.findByText("4009876");
  counts(0);
  const search = publicCard.getByLabelText("搜索被叫号码或技能组");
  fireEvent.change(search, { target: { value: "不存在" } });
  expect(publicCard.queryByText("4009876")).toBeNull();
  counts(0);
  fireEvent.change(search, { target: { value: "" } });
  const input = card.getByLabelText("检索未定向线路");
  for (const term of ["40098", "008640098", "技能组"]) {
    fireEvent.change(input, { target: { value: term } });
    expect(await card.findByRole("button", { name: /4009876/ })).toBeInTheDocument();
  }
  fireEvent.click(card.getByRole("button", { name: /4009876/ }));
  fireEvent.click(card.getByText("确认绑定"));
  await card.findByText("移出定向");
  expect(card.getByText("主管甲")).toBeInTheDocument();
  counts(1);
  expect(publicCard.queryByText("4009876")).toBeNull();
  expect(card.getByText("3")).toBeInTheDocument();
  expect(card.getByText("9")).toBeInTheDocument();
  fireEvent.click(card.getByRole("button", { name: "春客 · 0" }));
  counts(1);
  fireEvent.click(card.getByRole("button", { name: "全部定向 · 1" }));
  const toggle = card.getByRole("switch", { name: "启用线路 4009876" });
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"));
  expect(callsTo("callLoss.toggleLine")[0]?.input).toEqual({
    calledNumberRaw: raw,
    enabled: false,
  });
  fireEvent.click(card.getByText("查看曲线"));
  expect(await screen.findByRole("dialog")).toHaveTextContent("已关闭");
  await screen.findByRole("img", { name: "每日呼损量折线图" });
  expect(callsTo("callLoss.getLineTrend")[0]?.input).toEqual({ calledNumberRaw: raw, days: 30 });
  fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
  await waitFor(() => expect(card.getByText("确认绑定")).toBeDisabled());
  await waitFor(() => expect(input).toBeEnabled());
  fireEvent.change(input, { target: { value: "40098" } });
  expect(card.getByText("没有匹配的未定向线路")).toBeInTheDocument();
  const row = within(card.getByRole("group", { name: "4009876 定向职场" }));
  fireEvent.click(row.getByText("春客"));
  await card.findByText("主管乙");
  counts(1);
  expect(card.getByText("主管乙")).toBeInTheDocument();
  await waitFor(() => expect(card.getByText("移出定向")).toBeEnabled());
  fireEvent.click(card.getByText("移出定向"));
  await publicCard.findByText("4009876");
  counts(0);
  expect(card.queryByText("移出定向")).toBeNull();
  expect(publicCard.getByText("按比例分配")).toBeInTheDocument();
  expect(callsTo("callLoss.setLineDirectedSite").map((c) => c.input)).toEqual(
    ["shenghua", "chunke", null].map((directedSite) => ({ calledNumberRaw: raw, directedSite })),
  );
});

it("两个列表保持呼损量顺序，预置主组优先、追加标签与未推送状态可辨", async () => {
  const row = (n: string, site: string | null, count: number) => ({
    calledNumberRaw: "0086" + n,
    calledNumberDisplay: n,
    directedSite: site,
    enabled: false,
    presetSkillGroup: "主组",
    skillGroups: count ? ["主组", "其他组"] : ["主组"],
    isNew: false,
    todayCount: count,
    last30DaysCount: count,
    lastPushAt: count ? new Date().toISOString() : null,
  });
  renderApp({
    path: "/call-loss/settings",
    role: { name: "管理", permissions: ["call_loss.manage"] },
    trpc: {
      "callLoss.getConfig": {
        version: 1,
        enabledEndStatuses: [],
        shenghuaWeight: 50,
        chunkeWeight: 50,
      },
      "callLoss.managerOptions": [],
      "callLoss.recentPushes": [],
      "callLoss.listLines": [
        row("4009", null, 20),
        row("4011", "shenghua", 19),
        row("4001", "chunke", 12),
        row("4000", null, 0),
      ],
    },
  });
  await screen.findByText("尚未推送");
  const dir = within(screen.getByRole("region", { name: "职场定向推送线路" }));
  const pool = within(screen.getByRole("heading", { name: /^线路/ }).closest("section")!);
  for (const [table, ids] of [
    [dir, ["4011已关闭", "4001已关闭"]],
    [pool, ["4009", "4000"]],
  ] as const) {
    expect(table.getByRole("heading")).toHaveTextContent("2 条");
    const rows = table.getAllByRole("row").slice(1);
    expect(rows.map((r) => (r as HTMLTableRowElement).cells[0]?.textContent?.trim())).toEqual(ids);
    expect((rows[0] as HTMLTableRowElement).cells[1]).toHaveTextContent("主组其他组追加");
  }
  expect(pool.queryByText("新")).toBeNull();
});

it("进线配置在两表之前，95条线路分组分页，按职场和搜索重置，移出后钳制页码", async () => {
  const lines = Array.from({ length: 95 }, (_, i) => ({
    calledNumberRaw: "0086400" + (1000 + i),
    calledNumberDisplay: "400" + (1000 + i),
    directedSite: i < 10 ? "shenghua" : i === 10 ? "chunke" : null,
    skillGroups: [i === 10 ? "演示组" : "专线组"],
    enabled: false,
    todayCount: 95 - i,
    last30DaysCount: 95 - i,
    lastPushAt: null,
  }));
  renderApp({
    path: "/call-loss/settings",
    role: { name: "管理", permissions: ["call_loss.manage"] },
    trpc: {
      "callLoss.getConfig": {
        version: 1,
        enabledEndStatuses: [],
        shenghuaWeight: 50,
        chunkeWeight: 50,
      },
      "callLoss.managerOptions": [],
      "callLoss.recentPushes": [],
      "callLoss.listLines": () => lines,
      "callLoss.setLineDirectedSite": (input: { calledNumberRaw: string; directedSite: null }) => {
        lines[10]!.directedSite = null;
        return input;
      },
    },
  });
  await screen.findByText("4001011");
  const titles = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
  expect(titles).toEqual([
    "推送总开关",
    "推送时段",
    "职场自动分配",
    "进线配置",
    "职场定向推送线路11 条",
    "线路84 条",
    "最近推送",
  ]);
  expect(screen.queryByText("人工客服")).toBeNull();
  const dir = within(screen.getByRole("region", { name: "职场定向推送线路" }));
  const pool = within(screen.getByRole("heading", { name: /^线路/ }).closest("section")!);
  for (const card of [dir, pool]) {
    expect(card.getAllByRole("row")).toHaveLength(11);
    fireEvent.click(card.getByText("下一页"));
    expect(card.getByRole("button", { name: "第 2 页" })).toHaveAttribute("aria-current", "page");
  }
  fireEvent.click(pool.getByText("上一页"));
  fireEvent.click(pool.getByRole("button", { name: "第 9 页" }));
  expect(pool.getAllByRole("row")).toHaveLength(5);
  fireEvent.change(pool.getByLabelText("搜索被叫号码或技能组"), { target: { value: "专线组" } });
  expect(pool.getByText("4001011")).toBeInTheDocument();
  fireEvent.change(pool.getByLabelText("搜索被叫号码或技能组"), { target: { value: "4001094" } });
  expect(pool.queryByRole("navigation")).toBeNull();
  expect(pool.getByRole("heading")).toHaveTextContent("84 条");
  fireEvent.click(dir.getByText("盛华 · 10"));
  expect(dir.getAllByRole("row")).toHaveLength(11);
  expect(dir.queryByRole("navigation")).toBeNull();
  fireEvent.click(dir.getByText("全部定向 · 11"));
  expect(dir.getByText("4001000")).toBeInTheDocument();
  const search = dir.getByLabelText("搜索已定向线路");
  for (const term of ["00864001010", "4001010", "演示组"]) {
    fireEvent.change(search, { target: { value: term } });
    expect(dir.getByText("4001010")).toBeInTheDocument();
    expect(dir.getAllByRole("row")).toHaveLength(2);
    expect(dir.queryByRole("navigation")).toBeNull();
  }
  fireEvent.change(search, { target: { value: "" } });
  fireEvent.click(dir.getByText("下一页"));
  fireEvent.click(dir.getByText("移出定向"));
  await waitFor(() => expect(dir.getByRole("heading")).toHaveTextContent("10 条"));
  expect(dir.getByText("4001000")).toBeInTheDocument();
  expect(dir.queryByRole("navigation")).toBeNull();
  expect(pool.getByRole("heading")).toHaveTextContent("85 条");
});
