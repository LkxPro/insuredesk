import { CALL_LOSS_END_STATUS_LABELS, isExternalRole } from "@insuredesk/shared";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { prisma } from "../db.ts";
import type { CallLossConfig, Prisma } from "../generated/prisma/client.ts";

type Tx = Prisma.TransactionClient;
const time = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
  .nullable();
const weight = z.number().int().min(0).max(100);
const manager = z.string().trim().min(1).nullable();
export const configSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    masterEnabled: z.boolean(),
    scheduleStart: time,
    scheduleEnd: time,
    enabledEndStatuses: z
      .array(
        z
          .string()
          .trim()
          .refine((key) => Object.hasOwn(CALL_LOSS_END_STATUS_LABELS, key), "不支持的呼损结束状态"),
      )
      .max(100),
    emptyAgentAsLoss: z.boolean(),
    shenghuaEnabled: z.boolean(),
    chunkeEnabled: z.boolean(),
    shenghuaManagerId: manager,
    chunkeManagerId: manager,
    shenghuaWeight: weight,
    chunkeWeight: weight,
  })
  .strict()
  .refine((v) => v.shenghuaWeight + v.chunkeWeight === 100, "承接比例合计须为100")
  .refine(
    (v) =>
      v.scheduleStart === null
        ? v.scheduleEnd === null
        : v.scheduleEnd !== null && v.scheduleEnd !== v.scheduleStart,
    "请填写不同的开始和结束时间",
  );

export async function updateConfig(input: z.infer<typeof configSchema>, actor: string) {
  const { expectedVersion, ...patch } = input;
  return prisma.$transaction(async (tx) => {
    const before = await tx.callLossConfig.findUniqueOrThrow({ where: { id: 1 } });
    const changed = await tx.callLossConfig.updateMany({
      where: { id: 1, version: expectedVersion },
      data: {
        ...patch,
        cursor: 0,
        version: { increment: 1 },
        updatedAt: new Date(),
        updatedBy: actor,
      },
    });
    if (!changed.count) throw new TRPCError({ code: "CONFLICT", message: "配置已变化，请刷新" });
    const after = await tx.callLossConfig.findUniqueOrThrow({ where: { id: 1 } });
    await tx.callLossAudit.create({
      data: {
        actor,
        action: "updateConfig",
        payload: JSON.parse(JSON.stringify({ before, after })),
      },
    });
    return after;
  });
}

export function displayNumber(raw: string | null) {
  return raw?.replace(/^0086/, "") ?? null;
}

export async function listLines(search: string) {
  const term = search.trim();
  const displayTerm = displayNumber(term) || term;
  return prisma.$queryRaw<
    Array<{
      directedSite: DirectedSite | null;
      calledNumberRaw: string;
      calledNumberDisplay: string;
      skillGroups: string[];
      enabled: boolean;
      todayCount: number;
      last30DaysCount: number;
      presetSkillGroup: string | null;
      lastPushAt: Date | null;
      isNew: boolean;
    }>
  >`
    WITH bounds AS (SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date AS today)
    SELECT l."directedSite",l."calledNumberRaw",l."calledNumberDisplay",l."skillGroups",l."presetSkillGroup",l.enabled,l."lastPushAt",
      coalesce((l."firstSeenAt" AT TIME ZONE 'Asia/Shanghai')::date=b.today,false) AS "isNew",
      count(e."ticketId") FILTER (WHERE e."callStartedAt">=(b.today::timestamp AT TIME ZONE 'Asia/Shanghai'))::int AS "todayCount",
      count(e."ticketId")::int AS "last30DaysCount"
    FROM call_loss_lines l CROSS JOIN bounds b LEFT JOIN call_loss_events e
      ON e."calledNumber"=l."calledNumberRaw"
      AND e."callStartedAt">=((b.today-29)::timestamp AT TIME ZONE 'Asia/Shanghai')
      AND e."callStartedAt"<((b.today+1)::timestamp AT TIME ZONE 'Asia/Shanghai')
    WHERE strpos(l."calledNumberRaw",${term})>0 OR strpos(l."calledNumberDisplay",${displayTerm})>0
      OR EXISTS(SELECT 1 FROM unnest(l."skillGroups") g WHERE strpos(lower(g),lower(${term}::text))>0)
    GROUP BY l."calledNumberRaw",b.today
    ORDER BY "last30DaysCount" DESC, "todayCount" DESC,
      l."lastPushAt" DESC NULLS LAST, l."calledNumberDisplay" ASC, l."calledNumberRaw" ASC`;
}

export async function trend(raw: string, days: number) {
  const points = await prisma.$queryRaw<Array<{ date: string; count: number }>>`
    WITH dates AS (SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date-i AS day FROM generate_series(0,${days}::int-1) i)
    SELECT to_char(day,'YYYY-MM-DD') AS date,count(e."ticketId")::int AS count
    FROM dates LEFT JOIN call_loss_events e ON e."calledNumber"=${raw}
      AND e."callStartedAt">=(day::timestamp AT TIME ZONE 'Asia/Shanghai')
      AND e."callStartedAt"<((day+1)::timestamp AT TIME ZONE 'Asia/Shanghai')
    GROUP BY day ORDER BY day`;
  const counts = points.map((p) => p.count);
  const total = counts.reduce((a, b) => a + b, 0);
  return {
    points,
    today: counts.at(-1) ?? 0,
    total,
    dailyAverage: total / days,
    peak: Math.max(...counts),
  };
}

export function managerEligible(role: { system: boolean; permissions: string[] }) {
  return (
    !isExternalRole(role) &&
    (role.system || ["ticket.view", "ticket.assign"].every((p) => role.permissions.includes(p)))
  );
}

export type DirectedSite = "shenghua" | "chunke";

export async function setLineDirectedSite(
  calledNumberRaw: string,
  directedSite: DirectedSite | null,
  actor: string,
) {
  return prisma.$transaction(async (tx) => {
    const [line] = await tx.$queryRaw<{ directedSite: DirectedSite | null }[]>`
      SELECT "directedSite" FROM call_loss_lines WHERE "calledNumberRaw"=${calledNumberRaw} FOR UPDATE`;
    if (!line) throw new TRPCError({ code: "NOT_FOUND", message: "线路不存在，请刷新后重试" });
    if (line.directedSite !== directedSite) {
      await tx.callLossLine.update({
        where: { calledNumberRaw },
        data: { directedSite, updatedBy: actor, updatedAt: new Date() },
      });
      await tx.callLossAudit.create({
        data: {
          actor,
          action: "setLineDirectedSite",
          payload: { calledNumberRaw, previous: line.directedSite, directedSite },
        },
      });
    }
    return { calledNumberRaw, directedSite };
  });
}

async function validManager(tx: Tx, id: string | null) {
  const user = id
    ? await tx.user.findFirst({
        where: { id, active: true },
        select: { role: { select: { system: true, permissions: true } } },
      })
    : null;
  return user && managerEligible(user.role) ? id : null;
}

export async function chooseSite(
  tx: Tx,
  c: CallLossConfig,
  directedSite: DirectedSite | null = null,
) {
  // A directed line ignores shared weights and never moves the shared cursor.
  if (directedSite) {
    const enabled = directedSite === "shenghua" ? c.shenghuaEnabled : c.chunkeEnabled;
    const manager = directedSite === "shenghua" ? c.shenghuaManagerId : c.chunkeManagerId;
    const creatorId = enabled ? await validManager(tx, manager) : null;
    return { creatorId, siteKey: creatorId ? directedSite : null };
  }
  const sh = c.shenghuaEnabled && c.shenghuaWeight > 0;
  const ck = c.chunkeEnabled && c.chunkeWeight > 0;
  const pickSH =
    sh &&
    (!ck ||
      Math.floor(((c.cursor + 1) * c.shenghuaWeight) / 100) >
        Math.floor((c.cursor * c.shenghuaWeight) / 100));
  const siteKey = pickSH ? "shenghua" : ck ? "chunke" : null;
  const id = pickSH ? c.shenghuaManagerId : ck ? c.chunkeManagerId : null;
  const creatorId = await validManager(tx, id);
  await tx.callLossConfig.update({ where: { id: 1 }, data: { cursor: (c.cursor + 1) % 100 } });
  return { creatorId, siteKey: creatorId ? siteKey : null };
}

export function blockedReason(
  c: CallLossConfig,
  enabled: boolean,
  status: string | null,
  agent: string | null,
  at: Date,
) {
  if (!c.masterEnabled) return "master";
  if (!enabled) return "line";
  const start = c.scheduleStart,
    end = c.scheduleEnd;
  if (start && end) {
    const t = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Shanghai",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(at);
    if (!(start < end ? t >= start && t < end : t >= start || t < end)) return "schedule";
  }
  if (
    c.enabledEndStatuses.length &&
    !c.enabledEndStatuses.includes(status ?? "") &&
    !(c.emptyAgentAsLoss && !agent)
  )
    return "status";
  return null;
}
