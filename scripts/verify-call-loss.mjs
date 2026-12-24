// Run via stdin from apps/api in an isolated network namespace with a disposable restored DB only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ticketExportInputSchema } from "@insuredesk/shared";
import Fastify from "fastify";
import { prisma as db } from "./src/db.ts";
import { appRouter } from "./src/routers/index.ts";
import { registerCallLossPushRoute } from "./src/routes/call-loss-push.route.ts";
import { effectivePermissions } from "./src/services/auth.service.ts";
import { getDashboardAnalysisStats } from "./src/services/dashboard.service.ts";
import { exportTickets } from "./src/services/ticket-export.service.ts";

assert.equal(process.env.ISOLATED_LOSS_TEST, "1");
assert.match(
  process.env.DATABASE_URL,
  /^postgresql:\/\/postgres@127\.0\.0\.1:5432\/(postgres|rehearsal)$/,
);
const admin = await db.user.findFirstOrThrow({ where: { role: { system: true }, active: true } });
const second = await db.user.create({
  data: { username: randomUUID(), name: "测试二", roleId: admin.roleId },
});
const perms = effectivePermissions({ system: true, permissions: [] });
assert(!perms.includes("call_loss.manage"));
assert(!effectivePermissions({ system: false, permissions: [] }).includes("call_loss.manage"));
const caller = (u, permissions = perms) =>
  appRouter.createCaller({ user: { id: u.id, name: u.name, permissions } });
const a = caller(admin),
  b = caller(second);
await assert.rejects(a.callLoss.getConfig(), (e) => e.code === "FORBIDDEN");
const user = {
  id: admin.id,
  name: admin.name,
  permissions: effectivePermissions({ system: true, permissions: ["call_loss.manage"] }),
};
const api = appRouter.createCaller({ user }).callLoss;
const options = await api.managerOptions();
assert(options.some((o) => o.id === admin.id));
const config = async (patch) => {
  const { id, updatedAt, updatedBy, cursor, version, ...data } = await api.getConfig();
  return api.updateConfig({ ...data, ...patch, expectedVersion: version });
};
await config({
  shenghuaEnabled: true,
  chunkeEnabled: true,
  shenghuaManagerId: admin.id,
  chunkeManagerId: second.id,
  shenghuaWeight: 60,
  chunkeWeight: 40,
});
await assert.rejects(config({ shenghuaWeight: 65 }));
const app = Fastify({ logger: { level: "error" } });
process.env.CALL_LOSS_PUSH_TOKEN = randomUUID();
registerCallLossPushRoute(app, {});
const line = "0086" + Date.now(),
  base = "19" + String(Date.now()).slice(-7);
const payload = (n) => ({
  calledNumber: line,
  callStartedAt: new Date().toISOString(),
  customerPhone: base + String(n).padStart(2, "0"),
  callSessionId: randomUUID(),
  skillGroup: "测试组",
  endStatus: "ivrGiveUp",
});
async function push(x) {
  const r = await app.inject({
    method: "POST",
    url: "/api/integrations/call-loss/work-orders",
    headers: { authorization: "Bearer " + process.env.CALL_LOSS_PUSH_TOKEN },
    payload: x,
  });
  assert.equal(r.json().code, "0000");
  return r.json().data;
}
await config({
  masterEnabled: true,
  scheduleStart: null,
  scheduleEnd: null,
  enabledEndStatuses: [],
  emptyAgentAsLoss: false,
});
const firstBlocked = payload(0);
assert.equal((await push(firstBlocked)).reason, "line");
await api.toggleLine({ calledNumberRaw: line, enabled: true });
const ids = [];
for (let i = 0; i < 10; i++) ids.push((await push(payload(i))).ticketId);
const count = (creatorId) => db.ticket.count({ where: { id: { in: ids }, creatorId } });
assert.equal(await count(admin.id), 6);
assert.equal(await count(second.id), 4);
await config({ shenghuaWeight: 0, chunkeWeight: 100 });
const first = payload(10);
const replies = await Promise.all([
  push(first),
  push(first),
  ...Array.from({ length: 5 }, () => push({ ...payload(10), skillGroup: "其他组" })),
]);
assert.equal(new Set(replies.map((e) => e.ticketId)).size, 1);
assert.equal(replies.filter((e) => e.duplicate).length, 1);
assert.equal((await api.getConfig()).cursor, 1);
const ticketId = replies[0].ticketId;
const row = () => db.ticket.findUniqueOrThrow({ where: { id: ticketId } });
assert.equal((await row()).creatorId, second.id);
assert.equal((await row()).lossPending, 5);
await a.ticket.assign({ ticketId, assigneeId: admin.id });
const detail = await a.ticket.detail({ id: ticketId });
assert.equal(detail.source, "call_loss");
assert.equal(detail.callLoss.level, 3);
assert.equal(detail.processLogs.filter((l) => l.action === "call_loss_reminder").length, 5);
const mine = await caller(admin, []).ticket.myFollowing();
assert.equal(mine.items[0].id, ticketId);
assert.equal(mine.items[0].latestMessageAction, "call_loss_reminder");
assert(!(await b.ticket.myFollowing()).items.some((t) => t.id === ticketId));
const comment = (c, key = randomUUID()) =>
  c.ticket.addComment({ ticketId, remark: "测试跟进", clientMutationId: key });
await comment(b);
assert.equal((await row()).lossPending, 5);
const key = randomUUID();
await Promise.all([comment(a, key), comment(a, key)]);
assert.equal((await row()).lossPending, 2);
assert.equal((await row()).contactCount, 2);
for (const n of [1, 0, 0]) {
  await comment(a);
  assert.equal((await row()).lossPending, n);
}
const trend = await api.getLineTrend({ calledNumberRaw: line });
assert.equal(trend.points.length, 30);
assert.equal(trend.total, 16);
assert.equal(trend.today, 16);
const [l] = await api.listLines({ search: line.slice(4) });
assert.equal(l.todayCount, 16);
assert.equal(l.skillGroups.length, 2);
assert.equal(l.calledNumberDisplay, line.slice(4));
assert((await api.recentPushes()).some((e) => e.ticketId === ticketId));
await api.toggleLine({ calledNumberRaw: line, enabled: false });
const blocked = payload(11);
assert.equal((await push(blocked)).reason, "line");
assert((await push(blocked)).duplicate);
await api.toggleLine({ calledNumberRaw: line, enabled: true });
await config({ masterEnabled: false });
assert.equal((await push(payload(12))).reason, "master");
await config({ masterEnabled: true, enabledEndStatuses: ["waitingGiveUp"] });
assert.equal((await push(payload(13))).reason, "status");
await config({ emptyAgentAsLoss: true, chunkeEnabled: false, shenghuaEnabled: false });
const pool = await push(payload(14));
assert.equal((await db.ticket.findUniqueOrThrow({ where: { id: pool.ticketId } })).creatorId, null);
const deps = { prisma: db, clock: { now: () => new Date() } };
assert((await a.ticket.list({ source: ["call_loss"] })).items.every((t) => t.callLoss));
assert(
  (await getDashboardAnalysisStats(deps, user, {})).sources.some(
    (s) => s.source === "call_loss" && s.count > 0,
  ),
);
await exportTickets(
  deps,
  user,
  ticketExportInputSchema.parse({ source: ["call_loss"], format: "xlsx" }),
);
console.log(
  "PASS explicit permissions / ratios / dedup / same-phone concurrency / 5-2-1-0 / replay / bubbles / mine / lines / trend / blocks / source / dashboard / export",
);
const { listOpenApiTickets } = await import("./src/services/open-api-ticket.service.ts");
const { listOpenApiProcessLogs } = await import("./src/services/open-api-process-log.service.ts");
assert(
  (await listOpenApiTickets(deps, user, { source: ["call_loss"], limit: 20 })).data.some(
    (t) => t.source === "call_loss",
  ),
);
assert(
  (await listOpenApiProcessLogs(deps, user, { ticketId, limit: 50 })).data.some(
    (l) => l.action === "call_loss_reminder",
  ),
);
const { blockedReason } = await import("./src/services/call-loss.service.ts");
const night = { ...(await api.getConfig()), scheduleStart: "23:00", scheduleEnd: "06:00" };
assert.equal(blockedReason(night, true, null, null, new Date("2026-12-20T23:00+08:00")), null);
assert.equal(
  blockedReason(night, true, null, null, new Date("2026-12-21T06:00+08:00")),
  "schedule",
);
const stale = await api.getConfig();
await config({
  shenghuaEnabled: true,
  chunkeEnabled: true,
  shenghuaWeight: 100,
  chunkeWeight: 0,
  shenghuaManagerId: null,
});
const { id, updatedAt, updatedBy, cursor, version, ...staleInput } = stale;
await assert.rejects(
  api.updateConfig({ ...staleInput, expectedVersion: version }),
  (e) => e.code === "CONFLICT",
);
const missing = await push(payload(15));
assert.equal(
  (await db.ticket.findUniqueOrThrow({ where: { id: missing.ticketId } })).creatorId,
  null,
);
await push(payload(10));
await Promise.all([push(payload(10)), comment(a)]);
assert.equal((await row()).lossPending, 1);
await db.ticket.update({ where: { id: ticketId }, data: { status: "completed" } });
assert.notEqual((await push(payload(10))).ticketId, ticketId);
assert(!(await a.ticket.myFollowing()).items.some((t) => t.id === ticketId));
console.log(
  "PASS open APIs, overnight, optimistic lock, missing manager, simultaneous reply/push, completed exclusion",
);
await app.close();
await db.$disconnect();
