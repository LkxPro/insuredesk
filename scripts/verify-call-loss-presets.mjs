// Execute via stdin inside the API image, against an isolated disposable database clone only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { readPresetLines, seedCallLossLines } from "./src/data/call-loss-preset-lines.ts";
import { prisma as db } from "./src/db.ts";
import { registerCallLossPushRoute } from "./src/routes/call-loss-push.route.ts";
import { listLines } from "./src/services/call-loss.service.ts";

assert.equal(process.env.ISOLATED_LOSS_TEST, "1");
assert.equal(process.env.DATABASE_URL, "postgresql://postgres@127.0.0.1:5432/postgres");
const presetLines = readPresetLines(process.env.CALL_LOSS_PRESET_LINES_JSON);
const presets = new Map(presetLines.map((p) => [p.calledNumberRaw, p.skillGroup]));
assert.ok(presets.size > 0, "Set CALL_LOSS_PRESET_LINES_JSON before verification");
const index = async () =>
  new Map((await db.callLossLine.findMany()).map((l) => [l.calledNumberRaw, l]));
const existing = await index();
const sample = Array.from(existing.keys()).find((n) => presets.has(n));
if (sample)
  await db.callLossLine.update({
    where: { calledNumberRaw: sample },
    data: { enabled: true, directedSite: "chunke" },
  });
const before = await index();
await seedCallLossLines(db);
assert.equal(await seedCallLossLines(db), 0);
const after = await index();
assert.equal(after.size, new Set([...before.keys(), ...presets.keys()]).size);
for (const [n, l] of before) {
  const newer = after.get(n);
  if (!presets.has(n)) assert.deepEqual(newer, l);
  for (const k of ["enabled", "directedSite", "lastPushAt", "firstSeenAt"])
    assert.deepEqual(newer[k], l[k]);
  for (const g of l.skillGroups) if (g !== "人工客服") assert(newer.skillGroups.includes(g));
}
for (const [n, g] of presets) {
  const l = after.get(n);
  assert.equal(l.calledNumberDisplay, n.slice(4));
  assert.equal(l.skillGroups[0], g);
  assert.equal(l.presetSkillGroup, g);
  assert.equal(l.skillGroups.length, new Set(l.skillGroups).size);
  if (!before.has(n))
    assert.deepEqual(
      [l.enabled, l.directedSite, l.lastPushAt, l.firstSeenAt],
      [false, null, null, null],
    );
}
const ordered = await listLines("");
for (const [i, l] of ordered.entries()) {
  if (!l.lastPushAt) {
    assert.equal(l.isNew, false);
    assert.equal(l.last30DaysCount, 0);
  }
  if (i === 0) continue;
  const a = ordered[i - 1];
  const order =
    a.last30DaysCount - l.last30DaysCount ||
    a.todayCount - l.todayCount ||
    (a.lastPushAt?.getTime() ?? 0) - (l.lastPushAt?.getTime() ?? 0) ||
    l.calledNumberDisplay.localeCompare(a.calledNumberDisplay);
  assert(order >= 0);
}
const app = Fastify();
process.env.CALL_LOSS_PUSH_TOKEN = randomUUID();
registerCallLossPushRoute(app, {});
const raw = Array.from(presets.keys()).find((n) => !before.has(n));
const outside = "0086" + Date.now();
for (const n of [raw, outside]) {
  for (const skillGroup of ["人工客服", "附加乙", "附加甲", "附加乙", "  "]) {
    const res = await app.inject({
      method: "POST",
      url: "/api/integrations/call-loss/work-orders",
      headers: { authorization: "Bearer " + process.env.CALL_LOSS_PUSH_TOKEN },
      payload: {
        callSessionId: randomUUID(),
        callStartedAt: new Date().toISOString(),
        calledNumber: n,
        skillGroup,
        endStatus: "ivrGiveUp",
      },
    });
    assert.equal(res.json().data?.blocked, true);
  }
  const l = await db.callLossLine.findUniqueOrThrow({ where: { calledNumberRaw: n } });
  assert.equal(l.enabled, false);
  assert(l.lastPushAt && l.firstSeenAt);
  assert.deepEqual(
    l.skillGroups,
    n === raw ? [presets.get(n), "附加乙", "附加甲"] : ["附加乙", "附加甲"],
  );
}
assert.equal(await seedCallLossLines(db), 0);
console.log(
  "PASS presets, idempotent, old settings untouched, new and external lines disabled, null time, stable tags and ordering",
);
await app.close();
await db.$disconnect();
