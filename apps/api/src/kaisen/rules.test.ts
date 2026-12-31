import { ksFilter, ksListLabel, ksSubmit } from "@insuredesk/shared";
import { expect, it } from "vitest";
import { amountFor } from "./rules.ts";

it("任意正金额不超过应退且少退有原因", () => {
  const e = {
    expectedAmount: "288.00",
    refundTrades: [{ expectedAmount: "144" }, { expectedAmount: "144" }],
  };
  expect(amountFor(e, null)).toBe(28800);
  expect(amountFor(e, "287.99", "协商")).toBe(28799);
  expect(amountFor({ expectedAmount: "0.66" }, "0.66")).toBe(66);
  for (const v of ["0", "288.01", "-1", "0.009"]) expect(() => amountFor(e, v, "说明")).toThrow();
  expect(() => amountFor(e, "287", " ")).toThrow();
  expect(() => amountFor({ ...e, expectedAmount: "200" }, null)).toThrow();
});

it("提交协议不接收处理记录，备用金不需要银行字段", () => {
  for (const method of ["wechat", "alipay"]) {
    const input = {
      method,
      ticketId: "t",
      account: "user",
      reason: "指定渠道",
      same: true,
      checked: true,
    };
    expect(ksSubmit.safeParse(input).success).toBe(true);
    expect(ksSubmit.safeParse({ ...input, contact: "跟进" }).success).toBe(false);
  }
});
it("列表聚合不暴露多余筛选值", () => {
  for (const k of ["closed", "paid", "reserve", "review"])
    expect(ksFilter.safeParse(k).success).toBe(false);
  expect(
    ["collect", "wait", "reserve", "verify", "review", "failed", "paid", "closed"].map(ksListLabel),
  ).toEqual([
    "待填写信息",
    "待打款",
    "待打款",
    "待核实",
    "待核实",
    "打款失败",
    "已打款",
    undefined,
  ]);
});
