import { timingSafeEqual } from "node:crypto";
import { ksDecision, ksId, ksResult } from "@insuredesk/shared";
import { TRPCError } from "@trpc/server";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { prisma } from "../db.ts";
import { decide } from "./batches.ts";
import { allow, enabled } from "./core.ts";
import { pull } from "./oa.ts";
import { processPdf } from "./receipts.ts";
import { applyResult, readProof } from "./results.ts";
import { exportBatch, importBatch, paymentFile } from "./sheets.ts";

const routeLimit = 5 * 1024 * 1024;
function actor(req: FastifyRequest) {
  const user = req.authenticatedUser;
  allow(user && !user.isExternal && enabled());
  return user;
}
export function registerKs(app: FastifyInstance) {
  app.register(async (scope) => {
    scope.addHook("onRequest", async (req, reply) => {
      reply
        .header("Cache-Control", "private, no-store")
        .header("X-Content-Type-Options", "nosniff");
      if (req.headers["sec-fetch-site"] === "cross-site")
        return reply.code(403).send({ error: "仅允许本站访问" });
    });
    scope.setErrorHandler((err: unknown, req, reply) => {
      if (err instanceof TRPCError)
        return reply.code(err.code === "FORBIDDEN" ? 403 : 400).send({ error: err.message });
      if (err instanceof z.ZodError)
        return reply.code(400).send({ error: "请检查编号、金额、时间格式和图片，备注不能含卡号" });
      req.log.warn({ trace: req.id }, "凯森文件或回填请求未完成");
      return reply.code(400).send({ error: "文件、编号或结果异常，未完成处理，请刷新核对" });
    });
    scope.get("/api/kaisen/proofs/:id", async (req, reply) => {
      const { image, mime } = await readProof(
        actor(req),
        ksId.parse((req.params as { id: string }).id),
      );
      return reply.type(mime).send(image);
    });
    scope.post("/api/kaisen/result", { bodyLimit: routeLimit }, async (req) => {
      const u = actor(req),
        r = ksResult.parse(req.body);
      return {
        state: await prisma.$transaction((tx) => applyResult(tx, u, r, "ui"), { timeout: 20000 }),
      };
    });
    scope.post("/api/kaisen/receipt-pdf", { bodyLimit: 22 * 1024 * 1024 }, async (req) => {
      const u = actor(req),
        x = z
          .strictObject({
            id: ksId,
            body: z
              .string()
              .max(20 * 1024 * 1024)
              .optional(),
            hash: z.string().length(64).optional(),
            selected: z.string().length(64).optional(),
          })
          .parse(req.body);
      if (!x.body) return pull(x.id, u, x.hash, x.selected);
      try {
        return await processPdf(x.id, Buffer.from(x.body, "base64"), u, x.hash);
      } catch (err) {
        if (err instanceof TRPCError) throw err;
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "未识别有效招行出账回单，请勿上传流水查询表",
        });
      }
    });
    scope.post("/api/kaisen/export", async (req, reply) => {
      const user = actor(req);
      const input = z
        .strictObject({
          id: ksId,
          plain: z.boolean().default(false),
          mode: z.enum(["bank", "policy"]).optional(),
        })
        .parse(req.body);
      const xlsx = input.mode
        ? await paymentFile(input.id, input.mode, user)
        : await exportBatch(user, input.id, input.plain);
      return reply
        .header("content-disposition", "attachment; filename=kaisen.xlsx")
        .type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        .send(xlsx);
    });
    scope.post("/api/kaisen/import", { bodyLimit: 18 * 1024 * 1024 }, async (req) => {
      const user = actor(req);
      const x = z
        .strictObject({
          id: ksId,
          body: z
            .string()
            .min(1)
            .max(17 * 1024 * 1024),
          hash: z.string().length(64).optional(),
        })
        .parse(req.body);
      return importBatch(user, x.id, Buffer.from(x.body, "base64"), x.hash);
    });
    scope.post("/api/kaisen/automation", { bodyLimit: routeLimit }, async (req) => {
      const token = process.env.KS_HOOK_TOKEN;
      const secret = Buffer.from("Bearer " + token),
        given = Buffer.from(req.headers.authorization ?? "");
      allow(
        enabled() &&
          token &&
          token.length >= 32 &&
          secret.length === given.length &&
          timingSafeEqual(secret, given),
      );
      const x = z
        .discriminatedUnion("kind", [
          z.strictObject({ kind: z.literal("decision"), data: ksDecision }),
          z.strictObject({ kind: z.literal("result"), data: ksResult }),
        ])
        .parse(req.body);
      if (x.kind === "decision") {
        await decide(null, x.data);
        return { ok: true };
      }
      if (!x.data.batchId)
        throw new TRPCError({ code: "BAD_REQUEST", message: "自动回传仅接受指定批次" });
      return {
        ok: true,
        state: await prisma.$transaction((tx) => applyResult(tx, null, x.data, "hook"), {
          timeout: 20000,
        }),
      };
    });
  });
}
