import { prisma } from "../../apps/api/src/db.ts";

const url = new URL(process.env.DATABASE_URL ?? "");
if (
  process.env.INSUREDESK_RELEASE_DEMO !== "1" ||
  !["127.0.0.1", "localhost"].includes(url.hostname)
)
  throw new Error("Local demo only");
const user = await prisma.user.findUniqueOrThrow({
  where: { username: process.env.SCREENSHOT_USERNAME ?? "admin" },
  include: { role: true },
});
if (!user.role.system) throw new Error("Use the demo administrator");
if (!user.role.permissions.includes("call_loss.manage"))
  await prisma.role.update({
    where: { id: user.roleId },
    data: { permissions: { push: "call_loss.manage" } },
  });
const manager = await prisma.user.findUnique({ where: { username: "manager" } });
const config = {
  shenghuaEnabled: true,
  chunkeEnabled: true,
  shenghuaManagerId: user.id,
  chunkeManagerId: manager?.id ?? user.id,
};
await prisma.callLossConfig.upsert({
  where: { id: 1 },
  create: { id: 1, ...config },
  update: config,
});
for (const [i, tag] of ["保单咨询", "续保服务", "理赔咨询", "客户关怀"].entries()) {
  const calledNumberDisplay = `400000000${i}`;
  const calledNumberRaw = `0086${calledNumberDisplay}`;
  const data = {
    calledNumberDisplay,
    skillGroups: [tag],
    enabled: i !== 2,
    directedSite: i === 3 ? null : i === 1 ? "chunke" : "shenghua",
    lastPushAt: new Date(Date.now() - (i + 1) * 480000),
    firstSeenAt: null,
  };
  await prisma.callLossLine.upsert({
    where: { calledNumberRaw },
    create: { calledNumberRaw, ...data },
    update: data,
  });
}
await prisma.$disconnect();
