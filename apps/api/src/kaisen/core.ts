import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import {
  KS_AGREED,
  KS_LOST,
  type KsConfig,
  ksConfigSchema,
  NO_REFUND_COMPLETION_STATUS_ID,
  type Permission,
  type WorkOrderPushInput,
} from "@insuredesk/shared";
import { TRPCError } from "@trpc/server";
import type { Prisma, PrismaClient } from "../generated/prisma/client.ts";
import type { AuthenticatedUser } from "../services/auth.service.ts";
import { ensure } from "./rules.ts";
export type Tx = Prisma.TransactionClient;
export type Actor = AuthenticatedUser;
export const enabled = () => {
  const flag = process.env.KS_ENABLED;
  if (flag === "off" || flag === "false") return false;
  return flag === "on" || flag === "true" || process.env.KS_TEST_MODE === "on";
};
export const auth = (u: Actor, p: Permission) => !u.isExternal && u.permissions.includes(p);
export function allow(ok: unknown): asserts ok {
  if (!ok) throw new TRPCError({ code: "FORBIDDEN", message: "当前账号无权办理该笔退费" });
}
export const norm = (s: string) => s.trim().toUpperCase();
export const includes = (codes: string[], key: string) => codes.some((s) => norm(s) === norm(key));
export async function config(tx: Tx) {
  const row = await tx.ksSettings.findUnique({ where: { id: 1 } });
  const stored = row?.value;
  // Only new installations inherit the enabled defaults. Preserve missing legacy flags.
  const current = ksConfigSchema.parse(
    stored && typeof stored === "object" && !Array.isArray(stored)
      ? {
          autoOA: false,
          autoApprove: false,
          autoResult: false,
          callback: false,
          authorized: [],
          ...stored,
        }
      : (stored ?? {}),
  );
  // 旧模拟配置不能继承为真实的外部提报授权。
  if (stored && typeof stored === "object" && "simulate" in stored && stored.simulate === true)
    current.autoOA = false;
  return current;
}
export async function active(tx: Tx) {
  const c = await config(tx);
  ensure(enabled() && !c.paused, "凯森打款已暂停，保留在途记录，请联系管理员");
  return c;
}
export async function ticketLock(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM tickets WHERE id=${id} FOR UPDATE`;
}
export async function log(
  tx: Tx,
  actor: string,
  event: string,
  detail: string,
  ref: { batchId?: string | null; ticketId?: string; transferId?: string } = {},
) {
  await tx.ksLog.create({ data: { actor, event, detail, ...ref } });
}
export function boxed(id: string, data: Uint8Array) {
  const key = process.env.KS_SECRET;
  ensure(key && /^[0-9a-fA-F]{64}$/.test(key), "打款资料保护密钥未配置");
  const nonce = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "hex"), nonce);
  cipher.setAAD(Buffer.from(id));
  return Buffer.concat([nonce, cipher.update(data), cipher.final(), cipher.getAuthTag()]);
}
export function unbox(id: string, b: Uint8Array) {
  const data = Buffer.from(b),
    key = process.env.KS_SECRET;
  ensure(key && data.length > 28, "请检查密钥或收款数据");
  const cipher = createDecipheriv("aes-256-gcm", Buffer.from(key, "hex"), data.subarray(0, 12));
  cipher.setAAD(Buffer.from(id));
  cipher.setAuthTag(data.subarray(-16));
  return Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]);
}
export type Recipient = { name: string; bank: string; branch: string; account: string };
export const decrypt = (row: { id: string; encrypted: string }): Recipient =>
  JSON.parse(unbox("account/" + row.id, Buffer.from(row.encrypted, "base64")).toString());
export const validateChannel = (c: KsConfig, entity: string) =>
  ensure(
    includes(c.authorized, entity) && includes(c.codes, entity),
    "该经营主体尚未确认商户明文授权，不能进入银行代付",
  );
export async function installStatuses(db: PrismaClient) {
  if (!enabled()) return;
  await db.$transaction(async (tx) => {
    const entries = [
      [KS_AGREED, "达成一致退费"],
      [KS_LOST, "已打款多次失联"],
      [NO_REFUND_COMPLETION_STATUS_ID, "未退费结案"],
    ] as const;
    for (const [id, name] of entries) {
      const cur = await tx.completionStatus.findUnique({ where: { id } });
      if (!cur)
        await tx.completionStatus.create({
          data: { id, name, displayOrder: 100 + entries.findIndex((v) => v[0] === id) },
        });
    }
  });
}
export function identify(input: WorkOrderPushInput, c: KsConfig) {
  const names = [input.merchantCode, input.businessEntity, input.economicEntity].filter(
    (s): s is string => !!s,
  );
  const entity = names[0] ?? "",
    payChannel = input.paymentChannel ?? input.payChannel ?? "";
  const matches = names.filter((n) => includes(c.codes, n)).length;
  const hint = /凯森|凯盛/.test([input.companyName, input.productName, ...names].join(" "));
  const type = norm(input.refundType ?? "");
  const mode =
    (
      {
        协商退: "negotiated",
        当期退: "negotiated",
        正常退: "cash",
        现金价值: "cash",
        全额退: "full",
        NEGOTIATED: "negotiated",
        CASH: "cash",
        FULL: "full",
      } as Record<string, string>
    )[type] ?? "unknown";
  const verified =
    matches > 0 &&
    matches === names.length &&
    payChannel &&
    (!input.payChannel || input.payChannel === payChannel);
  if (!hint && !names.length && !payChannel && !type) return null;
  const stage = verified ? "collect" : matches > 0 || hint || !entity ? "verify" : "other";
  return { entity, payChannel, mode, stage };
}
export async function intake(tx: Tx, ticketId: string, input: WorkOrderPushInput) {
  if (!enabled()) return;
  const cfg = await config(tx);
  const fields = identify(input, cfg);
  if (!fields) return;
  if ((!cfg.intake || cfg.paused) && fields.stage !== "other") fields.stage = "verify";
  await tx.ksCase.create({ data: { ticketId, ...fields } });
  await log(
    tx,
    "jb-insurance",
    "接收退费",
    fields.stage === "verify"
      ? "经营主体或支付通道待核实"
      : fields.stage === "collect"
        ? "命中凯森主体"
        : "普通退费",
    { ticketId },
  );
}
