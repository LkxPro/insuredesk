import { afterAll, beforeAll, expect, it } from "vitest";
import { reserveReasons } from "../src/kaisen/reserve-reasons.ts";
import { appRouter } from "../src/routers/index.ts";
import { type IntegrationHarness, startIntegrationHarness } from "./integration-harness.ts";

let h: IntegrationHarness;
beforeAll(async () => {
  h = await startIntegrationHarness({ seed: ["rolesAndUsers"] });
});
afterAll(async () => {
  await h?.stop();
});
it("首次读取无写入，权限隔离，首次并发新增无丢失，完整排序及启停删除", async () => {
  const db = h.prisma;
  const reader = appRouter.createCaller({
    traceId: "reserve",
    sessionToken: null,
    user: {
      ...h.seeded.users.manager,
      roleId: "test",
      roleName: "test",
      permissions: [],
      requiredTicketFields: [],
      isExternal: false,
    },
  }).kaisenReserveReason;
  const service = reserveReasons("test");
  await expect(reader.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(reader.create({ name: "越权" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  const defaults = await reader.options();
  expect(defaults.map((r) => r.name)).toEqual([
    "客户不愿提供银行卡信息",
    "客户名下已无其他可用银行卡",
    "三方代为投诉",
    "首次商户号打款失败",
  ]);
  expect(await db.ksSettings.count({ where: { id: 2 } })).toBe(0);
  const [a, b] = await Promise.all([
    service.create(db, { name: "甲" }),
    service.create(db, { name: "乙" }),
  ]);
  const rows = await service.list(db);
  expect(rows).toHaveLength(6);
  expect(rows[0]).toMatchObject({ sortOrder: 1, pinned: false, usageCount: 0 });
  await expect(service.create(db, { name: "甲" })).rejects.toThrow("已存在");
  await expect(service.update(db, { id: a.id, name: b.name })).rejects.toThrow("已存在");
  await service.update(db, { id: a.id, name: "丙" });
  const ids = rows.map((r) => r.id).reverse();
  await expect(service.reorder(db, ids.slice(1))).rejects.toThrow("已变化");
  await expect(
    service.reorder(
      db,
      ids.map(() => a.id),
    ),
  ).rejects.toThrow("已变化");
  await service.reorder(db, ids);
  expect((await reader.options()).map((r) => r.id)).toEqual(ids);
  await service.setActive(db, a.id, false);
  expect(await reader.filterOptions()).toContainEqual({ id: a.id, name: "丙", active: false });
  expect(await reader.options()).toHaveLength(5);
  await service.delete(db, a.id);
  expect(await reader.filterOptions()).toHaveLength(5);
});
