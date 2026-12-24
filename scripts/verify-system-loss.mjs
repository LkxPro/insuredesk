// Use only with an isolated throwaway PostgreSQL clone via the container loopback.
import assert from "node:assert/strict";
import { getHTTPStatusCodeFromError } from "@trpc/server/http";
import { prisma } from "./src/db.ts";
import { appRouter } from "./src/routers/index.ts";
import { SessionService } from "./src/services/auth.service.ts";

assert.equal(process.env.DATABASE_URL, "postgresql://postgres@127.0.0.1:5432/postgres");
const u = await prisma.user.findFirstOrThrow({ where: { active: true, role: { system: true } } });
const get = () =>
  prisma.role.findUniqueOrThrow({
    where: { id: u.roleId },
    select: { name: true, permissions: true, system: true, requiredTicketFields: true },
  });
const before = await get();
const sessions = new SessionService(prisma, 300);
const token = await sessions.createSession(u.id);
async function client() {
  const user = await sessions.validateSession(token);
  return appRouter.createCaller({ user, sessionToken: token });
}
const forbidden = (e) => getHTTPStatusCodeFromError(e) === 403;
const has = async () => (await (await client()).auth.me()).permissions.includes("call_loss.manage");
const c = await client();
assert.equal(await has(), false);
await assert.rejects(c.callLoss.getConfig(), forbidden);
await assert.rejects(
  c.role.setSystemCallLoss({ enabled: true, permissions: ["ticket.view"] }),
  (e) => e.code === "BAD_REQUEST",
);
await assert.rejects(
  c.role.setSystemCallLoss({ enabled: true, id: u.roleId }),
  (e) => e.code === "BAD_REQUEST",
);
const other = await prisma.role.findFirstOrThrow({ where: { system: false } });
const fake = appRouter.createCaller({
  user: { id: u.id, roleId: other.id, permissions: ["role.edit_permission"] },
});
await assert.rejects(fake.role.setSystemCallLoss({ enabled: true }), forbidden);
await c.role.setSystemCallLoss({ enabled: true });
try {
  assert.equal(await has(), true);
  const active = await client();
  assert.ok((await active.callLoss.getConfig()).version > 0);
  await active.role.setSystemCallLoss({ enabled: true });
  assert.deepEqual(await get(), {
    ...before,
    permissions: [...before.permissions, "call_loss.manage"],
  });
  const deny = (e) => e.code === "PRECONDITION_FAILED";
  await assert.rejects(active.role.updatePermissions({ id: u.roleId, permissions: [] }), deny);
  await assert.rejects(
    active.role.updateRequiredFields({ id: u.roleId, requiredTicketFields: [] }),
    deny,
  );
  await assert.rejects(active.role.rename({ id: u.roleId, name: "不可修改" }), deny);
  await assert.rejects(active.role.delete({ id: u.roleId }), deny);
} finally {
  await c.role.setSystemCallLoss({ enabled: false });
}
assert.equal(await has(), false);
assert.deepEqual(await get(), before);
await assert.rejects((await client()).callLoss.getConfig(), forbidden);
await sessions.deleteSession(token);
await prisma.$disconnect();
console.log(
  "PASS: same session me + config 403 -> success -> 403, no core changes; rejected extra fields, wrong role, permissions, required fields, rename and deletion",
);
