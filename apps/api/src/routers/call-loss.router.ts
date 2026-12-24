import { z } from "zod";
import { prisma } from "../db.ts";
import {
  configSchema,
  displayNumber,
  listLines,
  managerEligible,
  setLineDirectedSite,
  trend,
  updateConfig,
} from "../services/call-loss.service.ts";
import { requirePermission, router } from "../trpc.ts";

const manage = requirePermission("call_loss.manage");
const numberKey = z.string().trim().min(1).max(100);
export const callLossRouter = router({
  overview: manage.query(async () => {
    const [counts] = await prisma.$queryRaw<
      Array<{ todayCount: number; enabledLines: number; unassigned: number }>
    >`
      SELECT (SELECT count(*)::int FROM call_loss_events WHERE "receivedAt" >=
        ((now() AT TIME ZONE 'Asia/Shanghai')::date::timestamp AT TIME ZONE 'Asia/Shanghai')
        AND "receivedAt" <= now()) AS "todayCount",
        (SELECT count(*)::int FROM call_loss_lines WHERE enabled) AS "enabledLines",
        (SELECT count(*)::int FROM tickets WHERE source='call_loss' AND "deletedAt" IS NULL
          AND "creatorId" IS NULL AND "assigneeId" IS NULL AND status='unassigned') AS unassigned`;
    return counts!;
  }),
  getConfig: manage.query(() => prisma.callLossConfig.findUniqueOrThrow({ where: { id: 1 } })),
  updateConfig: manage
    .input(configSchema)
    .mutation(({ ctx, input }) => updateConfig(input, ctx.user.id)),
  managerOptions: manage.query(async () => {
    const users = await prisma.user.findMany({
      where: { active: true },
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        team: true,
        role: { select: { system: true, permissions: true } },
      },
    });
    return users.map(({ role, ...u }) => ({ ...u, eligible: managerEligible(role) }));
  }),
  listLines: manage
    .input(z.object({ search: z.string().max(100).default("") }).optional())
    .query(({ input }) => listLines(input?.search ?? "")),
  setLineDirectedSite: manage
    .input(
      z.strictObject({
        calledNumberRaw: numberKey,
        directedSite: z.enum(["shenghua", "chunke"]).nullable(),
      }),
    )
    .mutation(({ input, ctx }) =>
      setLineDirectedSite(input.calledNumberRaw, input.directedSite, ctx.user.id),
    ),
  toggleLine: manage
    .input(z.object({ calledNumberRaw: numberKey, enabled: z.boolean() }))
    .mutation(({ ctx, input }) =>
      prisma.$transaction(async (tx) => {
        const line = await tx.callLossLine.update({
          where: { calledNumberRaw: input.calledNumberRaw },
          data: { enabled: input.enabled, updatedBy: ctx.user.id, updatedAt: new Date() },
        });
        await tx.callLossAudit.create({
          data: { actor: ctx.user.id, action: "toggleLine", payload: input },
        });
        return line;
      }),
    ),
  getLineTrend: manage
    .input(
      z.object({ calledNumberRaw: numberKey, days: z.number().int().min(1).max(365).default(30) }),
    )
    .query(({ input }) => trend(input.calledNumberRaw, input.days)),
  recentPushes: manage
    .input(z.object({ limit: z.number().int().min(1).max(100).default(20) }).optional())
    .query(async ({ input }) => {
      const events = await prisma.callLossEvent.findMany({
        take: input?.limit ?? 20,
        orderBy: [{ receivedAt: "desc" }, { callSessionId: "desc" }],
        select: {
          callSessionId: true,
          eventType: true,
          siteKey: true,
          receivedAt: true,
          callStartedAt: true,
          calledNumber: true,
          ticketId: true,
          ticket: {
            select: { workOrderNumber: true, creator: { select: { id: true, name: true } } },
          },
        },
      });
      return events.map(({ ticket, calledNumber, ...e }) => ({
        ...e,
        ...ticket,
        calledNumberDisplay: displayNumber(calledNumber),
      }));
    }),
});
