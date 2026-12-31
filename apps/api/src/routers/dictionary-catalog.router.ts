import type { CatalogSchemas } from "@insuredesk/shared";
import { TRPCError } from "@trpc/server";
import { prisma } from "../db.ts";
import {
  CatalogInUseError,
  CatalogNameConflictError,
  CatalogNotFoundError,
  CatalogOrderMismatchError,
  CatalogPinnedError,
  type CatalogService,
} from "../services/dictionary-catalog.service.ts";
import { protectedProcedure, requirePermission, router } from "../trpc.ts";

function translateError(error: unknown): never {
  if (
    error instanceof CatalogNameConflictError ||
    error instanceof CatalogInUseError ||
    error instanceof CatalogPinnedError ||
    error instanceof CatalogOrderMismatchError
  ) {
    throw new TRPCError({ code: "CONFLICT", message: error.message });
  }
  if (error instanceof CatalogNotFoundError) {
    throw new TRPCError({ code: "NOT_FOUND", message: error.message });
  }
  throw error;
}

export function createCatalogRouter(
  service: CatalogService | ((actor: string) => CatalogService),
  schemas: CatalogSchemas,
) {
  const catalog = (actor: string) => (typeof service === "function" ? service(actor) : service);
  const manageDictionaryProcedure = requirePermission("dictionary.manage");
  return router({
    list: manageDictionaryProcedure.query(({ ctx }) => catalog(ctx.user.id).list(prisma)),
    /** 建单/编辑/完结弹窗下拉的数据源：任何登录用户可读，只含启用项。 */
    options: protectedProcedure.query(({ ctx }) => catalog(ctx.user.id).listOptions(prisma)),
    /** 工单列表筛选的数据源：全目录含停用项，任何登录用户可读。 */
    filterOptions: protectedProcedure.query(({ ctx }) =>
      catalog(ctx.user.id).listFilterOptions(prisma),
    ),
    create: manageDictionaryProcedure
      .input(schemas.createInputSchema)
      .mutation(async ({ input, ctx }) => {
        try {
          return await catalog(ctx.user.id).create(prisma, input);
        } catch (error) {
          translateError(error);
        }
      }),
    update: manageDictionaryProcedure
      .input(schemas.updateInputSchema)
      .mutation(async ({ input, ctx }) => {
        try {
          return await catalog(ctx.user.id).update(prisma, input);
        } catch (error) {
          translateError(error);
        }
      }),
    setActive: manageDictionaryProcedure
      .input(schemas.setActiveInputSchema)
      .mutation(async ({ input, ctx }) => {
        try {
          return await catalog(ctx.user.id).setActive(prisma, input.id, input.active);
        } catch (error) {
          translateError(error);
        }
      }),
    reorder: manageDictionaryProcedure
      .input(schemas.reorderInputSchema)
      .mutation(async ({ input, ctx }) => {
        try {
          return await catalog(ctx.user.id).reorder(prisma, input.ids);
        } catch (error) {
          translateError(error);
        }
      }),
    delete: manageDictionaryProcedure
      .input(schemas.deleteInputSchema)
      .mutation(async ({ input, ctx }) => {
        try {
          return await catalog(ctx.user.id).delete(prisma, input.id);
        } catch (error) {
          translateError(error);
        }
      }),
  });
}
