import { afterEach, expect, it, vi } from "vitest";
import { approverName, extractProgress } from "./progress.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
it("按 open_id 查询姓名，成功缓存半小时，权限失败两分钟后恢复", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const http = vi
    .fn()
    .mockImplementationOnce(async () => Response.json({ code: 99991672 }))
    .mockImplementation(async () => Response.json({ code: 0, data: { user: { name: "李四" } } }));
  vi.stubGlobal("fetch", http);
  expect(await approverName("ou_denied", "mock")).toBe("");
  expect(await approverName("ou_denied", "mock")).toBe("");
  expect(http).toHaveBeenCalledTimes(1);
  vi.setSystemTime(Date.now() + 120001);
  expect(await approverName("ou_denied", "mock")).toBe("李四");
  expect(await approverName("ou_denied", "mock")).toBe("李四");
  expect(http).toHaveBeenCalledTimes(2);
  expect(http.mock.calls[0]?.[0]).toBe(
    "https://open.feishu.cn/open-apis/contact/v3/users/ou_denied?user_id_type=open_id",
  );
  vi.setSystemTime(Date.now() + 1800001);
  await approverName("ou_denied", "mock");
  expect(http).toHaveBeenCalledTimes(3);
});
it("通讯录异常不影响进度，时间线排序并保留发起和最新节点", async () => {
  const http = vi
    .fn()
    .mockRejectedValueOnce(Error("offline"))
    .mockImplementation(async () => new Response("", { status: 403 }));
  vi.stubGlobal("fetch", http);
  const pending = await extractProgress(
    {
      status: "PENDING",
      task_list: [{ status: "PENDING", open_id: "ou_network", node_name: "付款复核" }],
    },
    "mock",
  );
  expect(pending.pending[0]?.name).toBe("");
  const p = await extractProgress(
    {
      status: "CANCELED",
      timeline: [
        { type: "CANCEL", open_id: "ou_403", comment: "已取消", create_time: 1800000000099 },
        ...Array.from({ length: 35 }, (_, i) => ({ type: "PASS", create_time: 1800000000001 + i })),
        { type: "START", create_time: 1800000000000 },
      ],
    },
    "mock",
  );
  expect(p.timeline).toHaveLength(30);
  expect(p.timeline[0]?.type).toBe("START");
  expect(p.timeline.at(-1)?.type).toBe("CANCEL");
  expect(p.rejected).toMatchObject({ comment: "已取消", name: "" });
  expect(http).toHaveBeenCalledTimes(2);
});
