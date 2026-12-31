import { TRPCError } from "@trpc/server";
export function ensure(ok: unknown, message: string): asserts ok {
  if (!ok) throw new TRPCError({ code: "PRECONDITION_FAILED", message });
}
export function cents(value: string) {
  ensure(/^\d{1,8}(\.\d{1,2})?$/.test(value), "金额需为正数且最多两位小数");
  const [int, fraction = ""] = value.split(".");
  const amount = Number(int) * 100 + Number(fraction.padEnd(2, "0"));
  ensure(amount > 0 && amount <= 2147483647, "金额须在单笔可处理范围内");
  return amount;
}
export function yuan(value: number | bigint) {
  return (Number(value) / 100).toFixed(2);
}
export function amountFor(
  detail: { expectedAmount: string; refundTrades?: unknown },

  custom: string | null,
  reason = "",
) {
  const due = cents(detail.expectedAmount);
  if (detail.refundTrades != null) {
    ensure(Array.isArray(detail.refundTrades), "期次格式不正确");
    const periods = detail.refundTrades.map((t: { expectedAmount: string }) =>
      cents(t.expectedAmount),
    );
    ensure(periods.reduce((a, n) => a + n, 0) === due, "明细和应退合计不符，请联系弘梵核实");
  }
  const n = custom === null ? due : cents(custom);
  ensure(n <= due, "超出本次应退金额，请在弘梵申请二次退费");
  ensure(n === due || reason.trim(), "少退请填写原因");
  return n;
}
