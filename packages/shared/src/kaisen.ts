import { z } from "zod";
import { createCatalogSchemas } from "./dictionary-catalog.ts";
export const kaisenReserveReasonCatalogSchemas = createCatalogSchemas("原因");
export const KS_BANK_FAILURE_REASON = "首次商户号打款失败";
export const KS_AGREED = "ks_agreed_paid";
export const KS_LOST = "ks_paid_unreachable";
export const ksStages = {
  verify: "待核实主体",
  collect: "待收款信息",
  wait: "待打款",
  reserve: "待备用金付款",
  review: "打款待核实",
  failed: "打款失败需线下退款",
  paid: "已打款待回访",
  closed: "已完结",
  other: "其他退费",
} as const;
export const ksMethods = {
  bank: "商户号 · 银行卡",
  wechat: "备用金 · 微信",
  alipay: "备用金 · 支付宝",
};
export const ksModes = {
  negotiated: "协商退",
  cash: "正常退（现金价值）",
  full: "全额退",
  unknown: "待核实",
};
export const ksStates = {
  waiting: "待打款",
  batched: "已入批",
  review: "待核实",
  paid: "已付款",
  failed: "付款失败",
  void: "已作废",
};
export const ksBatchNames = {
  draft: "待提报",
  sending: "提交中",
  uncertain: "提交待核实",
  submitted: "审批中",
  approved: "财务处理中",
  rejected: "已驳回",
  finished: "已处理",
};
export const ksPhaseKeys = ["collect", "wait", "verify", "failed"] as const;
export const ksGroups = {
  collect: { label: "待填写信息", stages: ["collect"] },
  wait: { label: "待打款", stages: ["wait", "reserve"] },
  verify: { label: "待核实", stages: ["verify", "review"] },
  failed: { label: "打款失败", stages: ["failed"] },
} satisfies Record<
  (typeof ksPhaseKeys)[number],
  { label: string; stages: (keyof typeof ksStages)[] }
>;
export const ksFilter = z.enum(["ks", "non_ks", "untagged", ...ksPhaseKeys]);
export function ksListLabel(stage: string) {
  if (stage === "paid") return "已打款";
  return ksPhaseKeys
    .map((key) => ksGroups[key])
    .find((group) => group.stages.some((s) => s === stage))?.label;
}
export const ksConfigSchema = z.object({
  intake: z.boolean().default(true),
  autoBatch: z.boolean().default(true),
  callback: z.boolean().default(true),
  autoOA: z.boolean().default(true),
  autoApprove: z.boolean().default(true),
  autoResult: z.boolean().default(true),
  manual: z.boolean().default(true),
  reserve: z.boolean().default(true),
  alerts: z.boolean().default(true),
  paused: z.boolean().default(false),
  batchSize: z.number().int().min(1).max(100).default(10),
  waitMinutes: z.number().int().min(1).max(1440).default(120),
  remindMinutes: z.number().int().min(1).max(43200).default(120),
  codes: z.array(z.string().trim().min(1).max(60)).min(1).max(50).default(["KAISEN", "凯森"]),
  authorized: z.array(z.string().trim().min(1).max(60)).max(50).default(["KAISEN", "凯森"]),
});
export type KsConfig = z.output<typeof ksConfigSchema>;
export const ksId = z.string().trim().min(1).max(96);
export const ksNote = z
  .string()
  .trim()
  .max(240)
  .refine((s) => !/(?:\d[ -]?){12}/.test(s), "请勿在说明中填写卡号、证件号");
export const ksMode = z.enum(["negotiated", "cash", "full"]);
export const ksSubmit = z.strictObject({
  ticketId: ksId,
  method: z.enum(["bank", "wechat", "alipay"]),
  account: z.string().trim().min(1).max(80),
  bank: z.string().trim().max(100).default(""),
  branch: z.string().trim().max(100).default(""),
  same: z.boolean(),
  actual: z.string().trim().max(15).optional(),
  amountReason: ksNote.default(""),
  reason: ksNote.default(""),
  checked: z.literal(true),
});
export const ksClassify = z.strictObject({
  ticketId: ksId,
  entity: z.string().trim().min(1).max(60),
  payChannel: z.string().trim().min(1).max(60),
  mode: ksMode,
  reason: ksNote,
  kaisen: z.boolean(),
});
export const ksResult = z.strictObject({
  id: ksId,
  ticketId: ksId,
  batchId: ksId.nullable(),
  amount: z.string().trim().min(1).max(15),
  outcome: z.enum(["paid", "failed", "review"]),
  note: ksNote.default(""),
  image: z.string().max(4300000).optional(),
  paidAt: z.string().datetime({ offset: true }).optional(),
});
export type KsResult = z.output<typeof ksResult>;
export const ksDecision = z.strictObject({
  id: ksId,
  oaNo: ksId,
  action: z.enum(["submit", "approve", "reject"]),
  note: ksNote.default(""),
});

export const KS_PAGE_SIZES = [10, 20, 50, 100] as const;
export const ksPageSize = z.literal(KS_PAGE_SIZES).default(10);
const ksPage = z.number().int().positive().max(21_474_836).default(1);
export const ksOverview = z
  .object({
    page: ksPage,
    pageSize: ksPageSize,
    pendingPage: ksPage,
    pendingPageSize: ksPageSize,
    bankQ: z.string().trim().max(100).default(""),
    reserveQ: z.string().trim().max(100).default(""),
    bankPage: ksPage,
    bankPageSize: ksPageSize,
    bankState: z.enum(["", "paid", "pending", "issue"]).default(""),
    reservePage: ksPage,
    reservePageSize: ksPageSize,
    reserveMethod: z.enum(["", "wechat", "alipay"]).default(""),
    q: z.string().trim().max(100),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
  })
  .refine(({ from, to }) => !from || !to || from <= to, "开始日期不能晚于结束日期")
  .refine(
    ({ from, to }) => !from || !to || Date.parse(to) - Date.parse(from) < 366 * 86400000,
    "自定义日期最多 366 天",
  );
export type KsOverview = z.output<typeof ksOverview>;
