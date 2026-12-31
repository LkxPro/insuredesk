import { ksOverview } from "@insuredesk/shared";
import { expect, it } from "vitest";
import { sumSummary } from "./batches.ts";

it("备用金筛选默认值与方式边界", () => {
  const args = { q: "", page: 2 };
  expect(ksOverview.parse(args)).toMatchObject({ reservePage: 1, reserveMethod: "" });
  for (const opts of [{ reserveMethod: "bank" }, { reservePage: 0 }, { reservePage: 1.5 }])
    expect(ksOverview.safeParse({ ...args, ...opts }).success).toBe(false);
});
it("按方式和状态拆分有效备用金，排除银行卡和作废", () => {
  const group = (method: string, state: string, cents: number) => ({
    method,
    state,
    _count: 1,
    _sum: { cents },
  });
  const { summary, reserveSummary: r } = sumSummary(
    { _sum: { total: null, count: null }, _count: 0 },
    [
      group("wechat", "paid", 121),
      group("wechat", "waiting", 3),
      group("alipay", "paid", 85),
      group("alipay", "batched", 5),
      group("alipay", "failed", 6),
      group("wechat", "review", 7),
      group("bank", "paid", 99),
      group("wechat", "void", 900),
    ],
  );
  expect(r).toEqual({
    totalCount: 6,
    totalCents: 227,
    paidCount: 2,
    paidCents: 206,
    waitingCount: 2,
    waitingCents: 8,
    issueCount: 2,
    issueCents: 13,
    wechatCount: 3,
    wechatCents: 131,
    wechatPaidCount: 1,
    wechatPaidCents: 121,
    alipayCount: 3,
    alipayCents: 96,
    alipayPaidCount: 1,
    alipayPaidCents: 85,
  });
  expect(summary.reservePaidCents).toBe(r.paidCents);
  expect(summary.paidCents).toBe(305);
});

it("四个列表默认独立十条，只接受约定条数与银行卡状态", () => {
  const input = ksOverview.parse({ q: "" });
  expect(input).toMatchObject({
    page: 1,
    bankPage: 1,
    reservePage: 1,
    pendingPage: 1,
    bankState: "",
  });
  for (const key of ["pageSize", "pendingPageSize", "bankPageSize", "reservePageSize"] as const) {
    expect(input[key]).toBe(10);
    for (const n of [10, 20, 50, 100]) expect(ksOverview.parse({ q: "", [key]: n })[key]).toBe(n);
    for (const n of [0, 5, 11, 101, "20"])
      expect(ksOverview.safeParse({ q: "", [key]: n }).success).toBe(false);
  }
});
it("银行卡状态按分聚合且拒绝不安全金额", () => {
  const zero = { _count: 0, _sum: { total: null, count: null } };
  const rows = ["waiting", "batched", "failed", "review", "paid", "void"].map((state, i) => ({
    method: "bank",
    state,
    _count: 1,
    _sum: { cents: i + 1 },
  }));
  expect(sumSummary(zero, rows).bankSummary).toEqual({
    totalCount: 5,
    totalCents: 15,
    paidCount: 1,
    paidCents: 5,
    waitingCount: 1,
    waitingCents: 1,
    batchedCount: 1,
    batchedCents: 2,
    issueCount: 2,
    issueCents: 7,
  });
  expect(() =>
    sumSummary(zero, [
      ...rows,
      { method: "bank", state: "paid", _count: 1, _sum: { cents: Number.MAX_SAFE_INTEGER } },
    ]),
  ).toThrow("安全范围");
});

it("两种明细关键词独立去空、缺省与长度限制", () => {
  expect(ksOverview.parse({ q: "" })).toMatchObject({ bankQ: "", reserveQ: "" });
  expect(ksOverview.parse({ q: "", bankQ: "  wo  ", reserveQ: "  甲 " })).toMatchObject({
    bankQ: "wo",
    reserveQ: "甲",
  });
  for (const key of ["bankQ", "reserveQ"])
    expect(ksOverview.safeParse({ q: "", [key]: "a".repeat(101) }).success).toBe(false);
});
