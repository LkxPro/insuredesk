import {
  KS_AGREED,
  ksClassify,
  ksConfigSchema,
  ksDecision,
  ksId,
  ksNote,
  ksOverview,
  ksSubmit,
} from "@insuredesk/shared";
import { z } from "zod";
import { systemClock } from "../clock.ts";
import { prisma } from "../db.ts";
import { applyTicketDataScope } from "../services/data-scope.service.ts";
import { resolveTicket } from "../services/ticket-resolve.service.ts";
import { protectedProcedure, requirePermission, router } from "../trpc.ts";
import { batchDetail, decide, dissolve, makeBatch, manage, overview } from "./batches.ts";
import { classify, submit, visit, visitHistory, withdraw } from "./case.ts";
import { allow, auth, config, decrypt, enabled, includes, log } from "./core.ts";
import { connected, dispatch, sync } from "./oa.ts";
import { ensure, yuan } from "./rules.ts";

const settingsInput = ksConfigSchema.extend({ autoApprove: z.boolean().optional() });

const internal = protectedProcedure.use(({ ctx, next }) => {
  allow(enabled() && !ctx.user.isExternal);
  return next({ ctx });
});
const admin = internal.use(({ ctx, next }) => {
  allow(manage(ctx.user));
  return next({ ctx });
});
export const ksRouter = router({
  detail: requirePermission("ticket.view")
    .input(ksId)
    .query(async ({ ctx, input: id }) => {
      const u = ctx.user;
      allow(!u.isExternal);
      if (!enabled() || (!auth(u, "ticket.process") && !manage(u))) return null;
      const ticket = await prisma.ticket.findFirst({
        where: { id, deletedAt: null, source: "jb-insurance", ...applyTicketDataScope(u) },
        select: {
          status: true,
          assigneeId: true,
          ksCase: {
            include: {
              transfers: {
                orderBy: { createdAt: "asc" },
                select: {
                  id: true,
                  method: true,
                  cents: true,
                  encrypted: true,
                  state: true,
                  paidAt: true,
                  resultAt: true,
                  resultNote: true,
                  amountReason: true,
                  changeReason: true,
                  batchId: true,
                  createdAt: true,
                  receipt: { select: { transferId: true } },
                  batch: { select: { state: true, oaNo: true } },
                },
              },
            },
          },
        },
      });
      allow(ticket);
      const k = ticket.ksCase;
      if ((!k || k.stage === "other") && !manage(u)) return null;
      const c = await config(prisma);
      const logs = await prisma.ksLog.findMany({
        where: { ticketId: id },
        orderBy: { createdAt: "desc" },
        take: 50,
      });
      return {
        record: k
          ? {
              ...k,
              transfers: k.transfers.map(({ encrypted, ...r }) => ({
                ...r,
                recipient: decrypt({ id: r.id, encrypted }),
                amount: yuan(r.cents),
              })),
            }
          : null,
        logs,
        progress: k
          ? await visitHistory(
              prisma,
              id,
              k.transfers.filter((t) => t.state !== "void").at(-1)?.resultAt ?? k.createdAt,
            )
          : null,
        admin: manage(u),
        own: u.id === ticket.assigneeId,
        canAct:
          ticket.status !== "completed" &&
          !!ticket.assigneeId &&
          (u.id === ticket.assigneeId || manage(u)) &&
          auth(u, "ticket.process"),
        rules: {
          paused: c.paused,
          intake: c.intake,
          reserve: c.reserve,
          callback: c.callback,

          authorized: k && includes(c.authorized, k.entity),
        },
      };
    }),
  classify: admin.input(ksClassify).mutation(({ ctx, input }) => classify(ctx.user, input)),
  submit: internal.input(ksSubmit).mutation(({ ctx, input }) => submit(ctx.user, input)),
  withdraw: internal
    .input(z.strictObject({ id: ksId, reason: ksNote }))
    .mutation(({ ctx, input }) => withdraw(ctx.user, input.id, input.reason)),
  visit: internal
    .input(
      z.strictObject({
        id: ksId,
        result: z.enum(["received", "lost", "dispute", "unpaidLost"]),
        note: ksNote,
      }),
    )
    .mutation(({ ctx, input }) =>
      prisma.$transaction((tx) => visit(tx, ctx.user, input.id, input.result, input.note)),
    ),
  receive: internal
    .input(z.strictObject({ id: ksId, note: ksNote }))
    .mutation(({ ctx, input }) =>
      resolveTicket(
        { prisma, clock: systemClock },
        ctx.user,
        { ticketId: input.id, completionStatusId: KS_AGREED, remark: input.note },
        true,
      ),
    ),
  overview: admin.input(ksOverview).query(({ ctx, input }) => overview(ctx.user, input)),
  batch: internal.input(ksId).query(({ ctx, input }) => batchDetail(ctx.user, input)),
  group: admin.mutation(({ ctx }) => makeBatch(ctx.user)),
  dissolve: admin
    .input(z.strictObject({ id: ksId, note: ksNote }))
    .mutation(({ ctx, input }) => dissolve(ctx.user, input.id, input.note)),
  decision: admin.input(ksDecision).mutation(({ ctx, input }) => decide(ctx.user, input)),
  sendOA: admin.input(ksId).mutation(({ ctx, input }) => dispatch(input, ctx.user)),
  sync: admin.input(ksId).mutation(({ input }) => sync(input)),
  settings: admin.query(async () => ({
    config: await config(prisma),
    connected: connected(),

    logs: await prisma.ksLog.findMany({
      where: { event: "配置变更" },
      orderBy: { createdAt: "desc" },
      take: 12,
    }),
  })),
  configure: admin.input(settingsInput).mutation(({ ctx, input: submitted }) =>
    prisma.$transaction(async (tx) => {
      allow(auth(ctx.user, "role.edit_permission"));
      const old = await config(tx);
      const input = { ...submitted, autoApprove: submitted.autoApprove ?? old.autoApprove };
      const ready = connected();
      ensure(
        !input.autoApprove || old.autoApprove || ready.autoApprove,
        "请先配置原生 OA 和自动审批人名单",
      );
      ensure(!input.autoOA || old.autoOA || ready.native, "未配置原生 OA");
      ensure(
        !input.autoResult || old.autoResult || ready.hook || ready.details,
        "请先配置回传令牌或 OA 明细映射",
      );
      ensure(
        input.authorized.every((id) => includes(input.codes, id)),
        "明文授权只能对应已配置的主体编码",
      );

      const patch = Object.keys(input).filter(
        (k) =>
          JSON.stringify(old[k as keyof typeof old]) !==
          JSON.stringify(input[k as keyof typeof input]),
      );
      const data = { actor: ctx.user.id, value: input };
      await tx.ksSettings.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data });
      await log(
        tx,
        ctx.user.id,
        "配置变更",
        patch.map((x) => x + "=" + JSON.stringify(input[x as keyof typeof input])).join(" · "),
      );
      return input;
    }),
  ),
});
