import { prisma } from "../../apps/api/src/db.ts";

const url = new URL(process.env.DATABASE_URL ?? "");
if (
  process.env.INSUREDESK_RELEASE_DEMO !== "1" ||
  !["127.0.0.1", "localhost"].includes(url.hostname)
)
  throw new Error("Local demo only");
const user = await prisma.user.findUniqueOrThrow({
  where: { username: process.env.SCREENSHOT_USERNAME ?? "admin" },
});
const kind = await prisma.ticketKind.upsert({
  where: { key: "complaint" },
  update: {},
  create: { key: "complaint", name: "投诉", displayOrder: 1 },
});
const names = [
  "陈女士",
  "李先生",
  "徐先生",
  "周女士",
  "王先生",
  "黄女士",
  "邓先生",
  "梁女士",
  "张先生",
  "许女士",
  "刘女士",
  "杨先生",
  "秦先生",
  "吴女士",
  "罗先生",
  "林女士",
  "郑女士",
  "潘先生",
];
for (const [i, customerName] of names.entries()) {
  const id = `demo-ticket-return-${i}`;
  const now = new Date(Date.now() - 60000 * (6 + i * 8));
  const data = {
    source: "manual",
    kindId: kind.id,
    assigneeId: user.id,
    status: i % 3 ? "processing" : "assigned",
    assignedAt: now,
    createdAt: now,
    updatedAt: now,
    slaAnchorAt: now,
  };
  await prisma.ticket.upsert({ where: { id }, create: { id, ...data }, update: data });
  await prisma.ticketComplaintDetail.upsert({
    where: { ticketId: id },
    create: { ticketId: id, customerName },
    update: { customerName },
  });
}
await prisma.$disconnect();
