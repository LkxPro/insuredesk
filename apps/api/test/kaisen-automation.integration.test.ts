import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { config } from "../src/kaisen/core.ts";
import { connected, runOA, sync } from "../src/kaisen/oa.ts";
import { startIntegrationHarness } from "./integration-harness.ts";

it("新配置、显式关闭、审批归属、指定节点、失败降级与刷新防重", async () => {
  const h = await startIntegrationHarness({ seed: [] });
  try {
    const db = h.prisma;
    const initial = await config(db);
    expect(initial).toMatchObject({
      autoBatch: true,
      autoOA: true,
      autoApprove: true,
      autoResult: true,
      callback: true,
      intake: true,
      reserve: true,
      authorized: ["KAISEN", "凯森"],
    });
    vi.stubEnv("KS_ENABLED", "on");
    vi.stubEnv("KS_FEISHU_APP_ID", undefined);
    const user = randomUUID(),
      id = randomUUID(),
      instance = randomUUID(),
      code = randomUUID();
    let calls = 0,
      reads = 0;
    const http = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith("/internal")) return Response.json({ code: 0, tenant_access_token: "mock" });
      if (url.includes("/contact/")) return Response.json({ code: 99991672 });
      if (url.endsWith("/tasks/approve?user_id_type=open_id")) {
        calls++;
        expect(JSON.parse(String(init.body))).toMatchObject({
          task_id: "target",
          user_id: user,
          instance_code: instance,
          approval_code: code,
        });
        return Response.json(calls === 1 ? { code: 123, msg: "redacted" } : { code: 0 });
      }
      reads++;
      const task = {
        id: "target",
        open_id: user,
        status: calls >= 2 ? "APPROVED" : "PENDING",
        node_name: "复核",
      };
      return Response.json({
        code: 0,
        data: {
          approval_code: code,
          instance_code: instance,
          uuid: id,
          status: "PENDING",
          task_list: [
            task,
            task,
            { ...task, id: "done", status: "APPROVED" },
            { ...task, id: "skip", open_id: "other", status: "PENDING", node_name: "下一级" },
          ],
        },
      });
    });
    vi.stubGlobal("fetch", http);
    await runOA(initial, new Date());
    expect(http).not.toHaveBeenCalled();
    const off = { autoOA: false, autoResult: false, callback: false, authorized: [] };
    await db.ksSettings.create({ data: { id: 1, value: off, actor: "test" } });
    expect(await config(db)).toMatchObject({ ...off, autoApprove: false });
    await db.ksBatch.create({
      data: {
        id,
        oaNo: instance,
        connector: "feishu",
        state: "submitted",
        createdBy: "test",
        total: 1n,
        count: 1,
      },
    });
    vi.stubEnv("KS_FEISHU_APP_ID", "mock");
    vi.stubEnv("KS_FEISHU_SECRET", randomUUID());
    vi.stubEnv("KS_APPROVAL_CODE", code);
    vi.stubEnv("KS_OA_OPEN_ID", randomUUID());
    vi.stubEnv("KS_OA_FIELDS", JSON.stringify({ batch: "a", total: "b", count: "c" }));
    vi.stubEnv("KS_OA_AUTO_APPROVE_OPEN_IDS", undefined);
    expect(connected().autoApprove).toBe(false);
    vi.stubEnv("KS_OA_AUTO_APPROVE_OPEN_IDS", " , , ");
    expect(connected().autoApprove).toBe(false);
    await sync(id);
    expect(calls).toBe(0);
    vi.stubEnv("KS_OA_AUTO_APPROVE_OPEN_IDS", user);
    expect(connected().autoApprove).toBe(true);
    await db.ksSettings.update({
      where: { id: 1 },
      data: { value: { ...off, autoApprove: false } },
    });
    const disabledReads = reads;
    await sync(id);
    expect(reads).toBe(disabledReads + 1);
    expect(calls).toBe(0);
    await db.ksSettings.update({
      where: { id: 1 },
      data: { value: { ...off, autoApprove: true } },
    });
    await sync(id);
    expect(calls).toBe(1);
    expect(
      await db.ksLog.count({ where: { batchId: id, event: "自动审批失败", detail: "code=123" } }),
    ).toBe(1);
    const before = reads;
    await sync(id);
    expect(reads).toBe(before + 2);
    await sync(id);
    expect(calls).toBe(2);
    expect(
      await db.ksLog.count({
        where: { batchId: id, actor: "scheduler", event: "自动审批通过", detail: "复核 · target" },
      }),
    ).toBe(1);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await h.stop();
  }
});
