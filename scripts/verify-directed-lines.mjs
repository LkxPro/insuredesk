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
  shenghuaWeight: 0,
  chunkeWeight: 100,
});
const set = (directedSite) => api.setLineDirectedSite({ calledNumberRaw: line, directedSite });
const cursor = async () => (await api.getConfig()).cursor;
const ticket = async (r) => db.ticket.findUniqueOrThrow({ where: { id: r.ticketId } });
const blocked = payload(0);
const ticketsBefore = await db.ticket.count();
const cursorBefore = await cursor();
assert.equal((await push(blocked)).reason, "line");
assert.equal(
  (await db.callLossLine.findUniqueOrThrow({ where: { calledNumberRaw: line } })).enabled,
  false,
);
assert.equal(await db.ticket.count(), ticketsBefore);
assert.equal(await db.callLossEvent.count({ where: { callSessionId: blocked.callSessionId } }), 0);
assert.equal(await cursor(), cursorBefore);
await api.toggleLine({ calledNumberRaw: line, enabled: true });
assert.equal((await push(blocked)).duplicate, true);
const publicOne = await push({ ...payload(0), endStatusLabel: "IVR按键放弃" });
assert.equal(publicOne.eventType, "CREATE");
assert.equal(
  (await db.callLossLine.findUniqueOrThrow({ where: { calledNumberRaw: line } })).enabled,
  true,
);
assert.equal(
  (await db.ticketCallLossDetail.findUniqueOrThrow({ where: { ticketId: publicOne.ticketId } }))
    .endStatusLabel,
  "IVR期间用户放弃",
);
assert.match(
  (await db.ticketComplaintDetail.findUniqueOrThrow({ where: { ticketId: publicOne.ticketId } }))
    .customerRequest,
  /IVR期间用户放弃/,
);
console.log(
  "PASS new line off, blocked without ticket/event/quota, explicit enable retained, new session created, canonical IVR label",
);
assert.equal((await ticket(publicOne)).creatorId, second.id);
const before = await cursor();
assert.equal(before, 1);
await assert.rejects(
  a.callLoss.setLineDirectedSite({ calledNumberRaw: line, directedSite: "shenghua" }),
  (e) => e.code === "FORBIDDEN",
);
await assert.rejects(set("other"), (e) => e.code === "BAD_REQUEST");
await assert.rejects(
  db.callLossLine.update({ where: { calledNumberRaw: line }, data: { directedSite: "other" } }),
);
await set("shenghua");
assert.equal((await api.listLines({ search: line.slice(4) }))[0].directedSite, "shenghua");
for (let i = 1; i <= 5; i++) {
  const event = payload(i);
  const r = await push(event);
  assert.equal((await ticket(r)).creatorId, admin.id);
  assert.equal(
    (await db.callLossEvent.findUniqueOrThrow({ where: { callSessionId: event.callSessionId } }))
      .siteKey,
    "shenghua",
  );
  assert.equal((await push(event)).duplicate, true);
}
assert.equal(await cursor(), before);
await set("chunke");
const reminder = await push(payload(1));
assert.equal(reminder.eventType, "REMIND");
assert.equal((await ticket(reminder)).creatorId, admin.id);
assert.equal((await ticket(reminder)).lossPending, 1);
assert.equal(
  await db.processLog.count({
    where: { ticketId: reminder.ticketId, action: "call_loss_reminder" },
  }),
  1,
);
assert.equal((await ticket(await push(payload(6)))).creatorId, second.id);
assert.equal(await cursor(), before);
await api.toggleLine({ calledNumberRaw: line, enabled: false });
assert.equal((await push(payload(7))).reason, "line");
await api.toggleLine({ calledNumberRaw: line, enabled: true });
await config({ chunkeEnabled: false, shenghuaWeight: 100, chunkeWeight: 0 });
assert.equal((await ticket(await push(payload(8)))).creatorId, null);
await config({ chunkeEnabled: true, chunkeManagerId: null });
assert.equal((await ticket(await push(payload(9)))).creatorId, null);
await config({ chunkeManagerId: second.id });
await db.user.update({ where: { id: second.id }, data: { active: false } });
assert.equal((await ticket(await push(payload(10)))).creatorId, null);
assert.equal(await cursor(), 0);
await set(null);
assert.equal((await ticket(await push(payload(11)))).creatorId, admin.id);
assert.equal(await cursor(), 1);
assert.equal((await api.listLines({ search: line }))[0].directedSite, null);
assert.equal(
  await db.callLossAudit.count({
    where: { action: "setLineDirectedSite", payload: { path: ["calledNumberRaw"], equals: line } },
  }),
  3,
);
console.log(
  "PASS default/public + 100% directed even at weight 0 + cursor + blocked + duplicate + reminder + disabled/unbound/inactive fallback + remove + audit + permission and constraint",
);
await app.close();
await db.$disconnect();
