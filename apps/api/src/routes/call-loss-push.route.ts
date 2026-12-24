import { timingSafeEqual } from "node:crypto";
import {
  CALL_LOSS_END_STATUS_LABELS as END_STATUS_LABELS,
  nuclearBodyStatusSchema,
  prioritySchema,
} from "@insuredesk/shared";
import type { FastifyInstance } from "fastify";
import { prisma } from "../db.ts";
import type { Env } from "../env.ts";
import { blockedReason, chooseSite, type DirectedSite } from "../services/call-loss.service.ts";

const CODES = {
  Success: "0000",
  Invalid: "9998",
  SystemError: "9999",
} as const;

type Code = (typeof CODES)[keyof typeof CODES];

function envelope(code: Code, message: string, data: unknown = null) {
  return { success: code === CODES.Success, code, message, data };
}

function bearerMatches(authorization: string | undefined, token: string): boolean {
  const presented = /^Bearer\s+(.+)$/i.exec(authorization ?? "")?.[1];
  if (!presented) {
    return false;
  }
  const a = Buffer.from(presented);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

function asString(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, max);
}

const PLACEHOLDER_VALUES = new Set([
  "/",
  "-",
  "—",
  "。",
  ".",
  "无",
  "未知",
  "null",
  "none",
  "undefined",
  "n/a",
  "na",
]);

function cleanField(value: unknown, max: number): string | null {
  const text = asString(value, max);
  if (!text) return null;
  if (PLACEHOLDER_VALUES.has(text.toLowerCase())) return null;
  return text;
}

function cleanName(value: unknown): string | null {
  const text = cleanField(value, 100);
  if (!text) return null;
  if (text === "先生" || text === "女士") return null;
  return text;
}

function parseBoolean(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (text === "true" || text === "1" || text === "是") return true;
    if (text === "false" || text === "0" || text === "否") return false;
  }
  return null;
}

function parsePolicyNumbers(value: unknown): string[] {
  let list: unknown[] = [];
  if (Array.isArray(value)) {
    list = value;
  } else if (typeof value === "string" && value.trim()) {
    try {
      const decoded = JSON.parse(value);
      if (Array.isArray(decoded)) list = decoded;
    } catch {
      list = [];
    }
  }
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    const text = item.trim();
    if (!text) continue;
    const clipped = text.slice(0, 100);
    if (!out.includes(clipped)) out.push(clipped);
    if (out.length >= 50) break;
  }
  return out;
}

function parseSourceInfo(value: unknown): SourceInfoInput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  return {
    customerName: cleanName(input.customerName),
    policyNumbers: parsePolicyNumbers(input.policyNumbers),
    noPolicyNumber: parseBoolean(input.noPolicyNumber),
    project: cleanField(input.project, 200),
    brokerageEntity: cleanField(input.brokerageEntity, 200),
    paymentChannel: cleanField(input.paymentChannel, 200),
    internalOrderNumber: cleanField(input.internalOrderNumber, 200),
    nuclearBodyStatus: cleanField(input.nuclearBodyStatus, 200),
    hasContacted: parseBoolean(input.hasContacted),
    priority: cleanField(input.priority, 100),
    categoryName: cleanField(input.categoryName, 200),
    channelName: cleanField(input.channelName, 200),
    userFeedbackChannelName: cleanField(input.userFeedbackChannelName, 200),
    feedbackReceiveChannelName: cleanField(input.feedbackReceiveChannelName, 200),
  };
}

function formatShanghai(date: Date): string {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
}

interface SourceInfoInput {
  customerName: string | null;
  policyNumbers: string[];
  noPolicyNumber: boolean | null;
  project: string | null;
  brokerageEntity: string | null;
  paymentChannel: string | null;
  internalOrderNumber: string | null;
  nuclearBodyStatus: string | null;
  hasContacted: boolean | null;
  priority: string | null;
  categoryName: string | null;
  channelName: string | null;
  userFeedbackChannelName: string | null;
  feedbackReceiveChannelName: string | null;
}

interface CallLossInput {
  callSessionId: string;
  callStartedAt: Date;
  customerPhone: string | null;
  calledNumber: string | null;
  endStatus: string | null;
  endStatusLabel: string | null;
  skillGroup: string | null;
  queueDurationSeconds: number | null;
  agentAccount: string | null;
  triggerReason: string | null;
  sourceInfo: SourceInfoInput | null;
  raw: Record<string, unknown> | null;
}

function isUniqueConflict(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { code, meta, message } = error as {
    code?: unknown;
    meta?: { code?: unknown; message?: unknown };
    message?: unknown;
  };
  if (code === "P2002" || code === "23505" || meta?.code === "23505") return true;
  return [message, meta?.message].some(
    (text) =>
      typeof text === "string" &&
      (/\b23505\b/.test(text) ||
        (/callSessionId/i.test(text) && /unique constraint|duplicate key/i.test(text))),
  );
}

function inputWarnings(body: unknown): string[] {
  if (!body || typeof body !== "object" || Array.isArray(body)) return [];
  const { callSessionId, callStartedAt, queueDurationSeconds } = body as Record<string, unknown>;
  const warnings: string[] = [];
  if (typeof callSessionId === "string" && callSessionId.length > 200) {
    warnings.push("callSessionId_too_long");
  }
  if (
    typeof callStartedAt === "string" &&
    callStartedAt.trim() &&
    !/(?:Z|[+-]\d{2}:?\d{2}|UTC|GMT)$/i.test(callStartedAt.trim())
  ) {
    warnings.push("callStartedAt_missing_timezone");
  }
  if (typeof queueDurationSeconds === "number" && queueDurationSeconds > 2147483647) {
    warnings.push("queueDurationSeconds_int4_overflow");
  }
  return warnings;
}

function parseBody(
  body: unknown,
): { ok: true; value: CallLossInput } | { ok: false; message: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, message: "请求体必须是 JSON 对象" };
  }
  const input = body as Record<string, unknown>;
  const callSessionId = asString(input.callSessionId, 200);
  if (!callSessionId) {
    return { ok: false, message: "callSessionId 必填" };
  }
  const startedText = asString(input.callStartedAt, 64);
  if (!startedText) {
    return { ok: false, message: "callStartedAt 必填" };
  }
  const startedAt = new Date(startedText);
  if (Number.isNaN(startedAt.getTime())) {
    return { ok: false, message: "callStartedAt 不是合法时间" };
  }
  const queueRaw = input.queueDurationSeconds;
  let queueDurationSeconds: number | null = null;
  if (typeof queueRaw === "number" && Number.isFinite(queueRaw) && queueRaw >= 0) {
    queueDurationSeconds = Math.floor(queueRaw);
  }
  const endStatus = asString(input.endStatus, 100);
  const endStatusLabel =
    endStatus && Object.hasOwn(END_STATUS_LABELS, endStatus)
      ? END_STATUS_LABELS[endStatus as keyof typeof END_STATUS_LABELS]
      : asString(input.endStatusLabel, 200);
  const raw =
    typeof input.raw === "object" && input.raw !== null && !Array.isArray(input.raw)
      ? (input.raw as Record<string, unknown>)
      : null;
  return {
    ok: true,
    value: {
      callSessionId,
      callStartedAt: startedAt,
      customerPhone: asString(input.customerPhone, 50),
      calledNumber: asString(input.calledNumber, 100),
      endStatus,
      endStatusLabel,
      skillGroup: asString(input.skillGroup, 200),
      queueDurationSeconds,
      agentAccount: asString(input.agentAccount, 200),
      triggerReason: asString(input.triggerReason, 300),
      sourceInfo: parseSourceInfo(input.sourceInfo),
      raw,
    },
  };
}

function buildSummary(input: CallLossInput, extra: string[]): string {
  const label = input.endStatusLabel ?? input.endStatus ?? "未知";
  const lines = [
    "【呼损自动建单】",
    `进线时间：${formatShanghai(input.callStartedAt)}（Asia/Shanghai）`,
    `客户号码：${input.customerPhone ?? "未提供"}`,
    `被叫号码：${input.calledNumber?.replace(/^0086/, "") || "未提供"}`,
    `结束状态：${label}${input.endStatus ? `（${input.endStatus}）` : ""}`,
    `技能组：${input.skillGroup ?? "未知"}`,
    `排队时长：${
      input.queueDurationSeconds === null ? "未知" : `${input.queueDurationSeconds} 秒`
    }`,
    `客服账号：${input.agentAccount ?? "空值"}`,
    `触发口径：${input.triggerReason ?? "未知"}`,
    `会话ID：${input.callSessionId}`,
  ];
  if (extra.length) lines.push("—— 随附信息 ——", ...extra);
  return lines.join("\n");
}

export function registerCallLossPushRoute(app: FastifyInstance, env: Env) {
  app.register((scope, _opts, done) => {
    scope.setErrorHandler((error, req, reply) => {
      const statusCode = (error as { statusCode?: number }).statusCode ?? 500;
      if (statusCode >= 400 && statusCode < 500) {
        return reply.code(200).send(envelope(CODES.Invalid, "参数校验失败: 请求体不是合法 JSON"));
      }
      req.log.error({ err: error }, "call-loss push failed");
      return reply.code(200).send(envelope(CODES.SystemError, "系统繁忙"));
    });

    scope.post("/api/integrations/call-loss/work-orders", async (req, reply) => {
      const token = process.env.CALL_LOSS_PUSH_TOKEN || env.JB_INSURANCE_PUSH_TOKEN;
      if (!token) {
        return reply.code(200).send(envelope(CODES.SystemError, "呼损建单服务未配置令牌"));
      }
      if (!bearerMatches(req.headers.authorization, token)) {
        return reply.code(401).send(envelope(CODES.Invalid, "认证失败"));
      }

      const warnings = inputWarnings(req.body);
      if (warnings.length) req.log.warn({ warnings }, "call-loss input warning");
      const parsed = parseBody(req.body);
      if (!parsed.ok) {
        return reply.code(200).send(envelope(CODES.Invalid, `参数校验失败: ${parsed.message}`));
      }
      const input = parsed.value;

      try {
        const source = input.sourceInfo;
        const [categoryRow, channelRow, userFeedbackChannelRow, feedbackReceiveChannelRow] =
          await Promise.all([
            source?.categoryName
              ? prisma.ticketCategory.findFirst({
                  where: { name: source.categoryName, active: true },
                  select: { id: true },
                })
              : null,
            source?.channelName
              ? prisma.channel.findFirst({
                  where: { name: source.channelName, active: true },
                  select: { id: true },
                })
              : null,
            source?.userFeedbackChannelName
              ? prisma.userFeedbackChannel.findFirst({
                  where: { name: source.userFeedbackChannelName, active: true },
                  select: { id: true },
                })
              : null,
            source?.feedbackReceiveChannelName
              ? prisma.feedbackReceiveChannel.findFirst({
                  where: { name: source.feedbackReceiveChannelName, active: true },
                  select: { id: true },
                })
              : null,
          ]);

        const now = new Date();
        const policyNumbers = source?.policyNumbers ?? [];
        const nuclearBodyStatus =
          nuclearBodyStatusSchema.safeParse(source?.nuclearBodyStatus).data ?? null;
        const priority = prioritySchema.safeParse(source?.priority).data ?? null;
        const extra: string[] = [];
        const fallback = (label: string, value: unknown, mapped: unknown) => {
          if (mapped != null || value == null) return;
          if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean")
            return;
          const text = String(value).trim();
          if (text) extra.push(`${label}原文：${text}`);
        };
        if (source) {
          const original = (req.body as { sourceInfo: Record<string, unknown> }).sourceInfo;
          fallback("核保/核身", original.nuclearBodyStatus, nuclearBodyStatus);
          fallback("优先级", original.priority, priority);
          fallback("客诉类别", original.categoryName, categoryRow);
          fallback("反馈渠道", original.channelName, channelRow);
          fallback("用户反馈渠道", original.userFeedbackChannelName, userFeedbackChannelRow);
          fallback(
            "反馈信息接收渠道",
            original.feedbackReceiveChannelName,
            feedbackReceiveChannelRow,
          );
          fallback("客户姓名", original.customerName, source.customerName);
          fallback("项目", original.project, source.project);
          fallback("经纪主体", original.brokerageEntity, source.brokerageEntity);
          fallback("支付渠道", original.paymentChannel, source.paymentChannel);
          fallback("内部订单号", original.internalOrderNumber, source.internalOrderNumber);
          fallback("客户曾进线", original.hasContacted, source.hasContacted);
          fallback(
            "无保单号",
            original.noPolicyNumber,
            source.noPolicyNumber && policyNumbers.length ? null : source.noPolicyNumber,
          );
          if (Array.isArray(original.policyNumbers)) {
            for (const item of original.policyNumbers) {
              if (!policyNumbers.includes(String(item).trim())) fallback("保单号", item, null);
            }
          } else if (!policyNumbers.length && original.policyNumbers !== "[]") {
            fallback("保单号", original.policyNumbers, null);
          }
        }
        const customerRequest = buildSummary(input, extra);
        const rawJson = JSON.stringify({
          ...(input.raw ?? {}),
          ...(source ? { sourceInfo: source } : {}),
        });

        const result = await prisma.$transaction(
          async (tx) => {
            const { callSessionId, customerPhone, calledNumber, callStartedAt, skillGroup } = input;
            // Locks are transaction-scoped. Always acquire session before phone.
            await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(101,hashtext(${callSessionId}))`;
            const [normalized] = await tx.$queryRaw<
              { key: string | null }[]
            >`SELECT call_loss_phone(${customerPhone}::text) AS key`;
            const phoneKey = normalized?.key ?? null;
            if (phoneKey)
              await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(102,hashtext(${phoneKey}))`;
            let enabled = true;
            let directedSite: DirectedSite | null = null;
            if (calledNumber) {
              await tx.$executeRaw`INSERT INTO call_loss_lines("calledNumberRaw","calledNumberDisplay",enabled)
                VALUES (${calledNumber},regexp_replace(${calledNumber},'^0086',''),false) ON CONFLICT ("calledNumberRaw") DO NOTHING`;
              const [line] = await tx.$queryRaw<
                { enabled: boolean; directedSite: DirectedSite | null }[]
              >`
                SELECT enabled,"directedSite" FROM call_loss_lines WHERE "calledNumberRaw"=${calledNumber} FOR UPDATE`;
              if (!line) throw new Error("呼损线路不存在");
              enabled = line.enabled;
              directedSite = line.directedSite;
            }
            await tx.$queryRaw`SELECT id FROM call_loss_config WHERE id=1 FOR UPDATE`;
            const config = await tx.callLossConfig.findUniqueOrThrow({ where: { id: 1 } });
            const configVersion = config.version;
            const reason = blockedReason(config, enabled, input.endStatus, input.agentAccount, now);
            const previous = await tx.callLossEvent.findUnique({
              where: { callSessionId },
              select: { ticketId: true, ticket: { select: { workOrderNumber: true } } },
            });
            if (previous && reason) return { blocked: true, reason, duplicate: true };
            if (previous)
              return {
                ticketId: previous.ticketId,
                workOrderNumber: previous.ticket.workOrderNumber,
                duplicate: true,
              };
            const ignored = await tx.callLossBlocked.findUnique({ where: { callSessionId } });
            if (ignored) return { blocked: true, reason: ignored.reason, duplicate: true };
            if (calledNumber) {
              await tx.$executeRaw`UPDATE call_loss_lines SET
                "firstSeenAt"=coalesce("firstSeenAt",clock_timestamp()),
                "lastPushAt"=greatest("lastPushAt",clock_timestamp()),
                "skillGroups"=ARRAY(
                  SELECT g FROM unnest(ARRAY["presetSkillGroup"] || "skillGroups" || ARRAY[${skillGroup}::text])
                    WITH ORDINALITY AS tags(g,pos)
                  WHERE g IS NOT NULL AND trim(g) NOT IN ('','人工客服') GROUP BY g ORDER BY min(pos)
                )
                WHERE "calledNumberRaw"=${calledNumber}`;
            }
            if (reason) {
              await tx.callLossBlocked.create({
                data: { callSessionId, reason, calledNumber, configVersion },
              });
              return { blocked: true, reason, duplicate: false };
            }
            const kind = await tx.ticketKind.findUnique({ where: { key: "call_loss" } });
            if (!kind?.active) throw new Error("呼损工单种类未配置或已停用");
            const [match] = phoneKey
              ? await tx.$queryRaw<{ id: string; workOrderNumber: string }[]>`
            SELECT id,"workOrderNumber" FROM tickets
            WHERE "kindId"=${kind.id} AND "lossPhoneKey"=${phoneKey} AND "deletedAt" IS NULL AND status<>'completed'
            ORDER BY CASE status WHEN 'processing' THEN 0 WHEN 'assigned' THEN 1 ELSE 2 END,"createdAt" DESC,id DESC LIMIT 1 FOR UPDATE`
              : [];
            const event = {
              callSessionId,
              customerPhone,
              phoneKey,
              calledNumber,
              callStartedAt,
              receivedAt: new Date(),
              configVersion,
              raw: JSON.parse(JSON.stringify({ ...input, raw: JSON.parse(rawJson) })),
            };
            if (match) {
              const log = await tx.processLog.create({
                data: {
                  ticketId: match.id,
                  action: "call_loss_reminder",
                  operatorId: "call-loss-push",
                  operatorName: "呼损提醒",
                  internalOnly: true,
                  at: event.receivedAt,
                  remark: `【进线呼损】${formatShanghai(callStartedAt)} ${customerPhone} 客户再次进线 ${callSessionId}，产生呼损，烦请及时跟进`,
                },
              });
              const first = await tx.callLossEvent.findFirst({
                where: { ticketId: match.id, eventType: "CREATE" },
                select: { siteKey: true },
              });
              await tx.callLossEvent.create({
                data: {
                  ...event,
                  ticketId: match.id,
                  eventType: "REMIND",
                  processLogId: log.id,
                  siteKey: first?.siteKey,
                },
              });
              await tx.ticket.update({
                where: { id: match.id },
                data: { lossPending: { increment: 1 } },
              });
              return {
                ticketId: match.id,
                workOrderNumber: match.workOrderNumber,
                duplicate: false,
                eventType: "REMIND",
              };
            }
            const { creatorId, siteKey } = await chooseSite(tx, config, directedSite);
            if (!creatorId)
              req.log.warn(
                { siteKey, directedSite, configVersion },
                "call-loss pending manager assignment",
              );
            const created = await tx.ticket.create({
              data: {
                source: "call_loss",
                creatorId,
                assigneeId: null,
                lossPending: 0,
                kindId: kind.id,
                contactPhone: input.customerPhone,
                createdAt: now,
                slaAnchorAt: input.callStartedAt,
                status: "unassigned",
                complaintDetail: {
                  create: {
                    feedbackTime: input.callStartedAt,
                    contactTime: input.callStartedAt,
                    phone: input.customerPhone,
                    customerRequest,
                    contactId: input.callSessionId,
                    customerName: source?.customerName ?? null,
                    policyNumbers,
                    noPolicyNumber: source?.noPolicyNumber === true && policyNumbers.length === 0,
                    project: source?.project ?? null,
                    brokerageEntity: source?.brokerageEntity ?? null,
                    paymentChannel: source?.paymentChannel ?? null,
                    internalOrderNumber: source?.internalOrderNumber ?? null,
                    nuclearBodyStatus,
                    hasContacted: source?.hasContacted ?? null,
                    priority,
                    categoryId: categoryRow?.id ?? null,
                    channelId: channelRow?.id ?? null,
                    userFeedbackChannelId: userFeedbackChannelRow?.id ?? null,
                    feedbackReceiveChannelId: feedbackReceiveChannelRow?.id ?? null,
                  },
                },
              },
              select: { id: true, workOrderNumber: true },
            });

            const creationLog = await tx.processLog.create({
              data: {
                ticketId: created.id,
                operatorId: "call-loss-push",
                operatorName: "呼损自动建单",
                action: "create",
                remark: "呼损自动建单",
                at: now,
              },
            });

            await tx.$executeRaw`
            INSERT INTO ticket_call_loss_details (
              "ticketId", "callSessionId", "callStartedAt", "customerPhone", "calledNumber",
              "endStatus", "endStatusLabel", "skillGroup", "queueDurationSeconds",
              "agentAccount", "triggerReason", "raw"
            ) VALUES (
              ${created.id}, ${input.callSessionId}, ${input.callStartedAt}, ${input.customerPhone}, ${input.calledNumber},
              ${input.endStatus}, ${input.endStatusLabel}, ${input.skillGroup}, ${input.queueDurationSeconds},
              ${input.agentAccount}, ${input.triggerReason}, ${rawJson}::jsonb
            )
          `;

            await tx.callLossEvent.create({
              data: {
                ...event,
                ticketId: created.id,
                eventType: "CREATE",
                processLogId: creationLog.id,
                siteKey,
              },
            });
            return {
              ticketId: created.id,
              workOrderNumber: created.workOrderNumber,
              duplicate: false,
              eventType: "CREATE",
            };
          },
          { maxWait: 5000, timeout: 15000 },
        );
        return reply
          .code(200)
          .send(
            envelope(
              CODES.Success,
              result.duplicate ? "重复推送" : "blocked" in result ? "已按配置拦截" : "",
              result,
            ),
          );
      } catch (error) {
        if (isUniqueConflict(error)) {
          const existing = await prisma.$queryRaw<Array<{ ticketId: string }>>`
            SELECT "ticketId" FROM call_loss_events
            WHERE "callSessionId" = ${input.callSessionId}
            LIMIT 1
          `;
          if (existing.length > 0) {
            const ticket = await prisma.ticket.findUnique({
              where: { id: existing[0]!.ticketId },
              select: { id: true, workOrderNumber: true },
            });
            return reply.code(200).send(
              envelope(CODES.Success, "重复推送，已返回首个工单", {
                ticketId: ticket?.id ?? existing[0]!.ticketId,
                workOrderNumber: ticket?.workOrderNumber ?? null,
                duplicate: true,
              }),
            );
          }
        }
        req.log.error({ err: error, callSessionId: input.callSessionId }, "call-loss push failed");
        return reply.code(200).send(envelope(CODES.SystemError, "系统繁忙"));
      }
    });

    done();
  });
}
