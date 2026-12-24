import { prisma } from "../../apps/api/src/db.ts";

const url = new URL(process.env.DATABASE_URL ?? "");
if (
  process.env.INSUREDESK_RELEASE_DEMO !== "1" ||
  !["127.0.0.1", "localhost"].includes(url.hostname)
)
  throw new Error("Local demo only");
const username = process.env.SCREENSHOT_USERNAME ?? "admin";
const user = await prisma.user.findUniqueOrThrow({ where: { username } });
const kind = await prisma.ticketKind.upsert({
  where: { key: "call_loss" },
  create: { key: "call_loss", name: "呼损", displayOrder: 3 },
  update: {},
});
for (const [i, count] of [3, 2, 1, 0].entries()) {
  const id = `demo-loss-1224-${i}`;
  const now = new Date(Date.now() - (i + 1) * 480000);
  const data = {
    source: "call_loss",
    kindId: kind.id,
    assignedAt: now,
    createdAt: now,
    slaAnchorAt: now,
    assigneeId: user.id,
    status: "assigned",
    lossPending: count,
    contactPhone: `1300000000${i}`,
  };
  await prisma.ticket.upsert({ where: { id }, create: { id, ...data }, update: data });
  const customerName = ["陈女士", "林先生", "刘女士", "周先生"][i];
  await prisma.ticketComplaintDetail.upsert({
    where: { ticketId: id },
    create: { ticketId: id, customerName },
    update: { customerName },
  });
  for (let j = 0; j <= count; j++) {
    const callSessionId = j === 0 ? id : `${id}-${j}`;
    const event = {
      ticketId: id,
      calledNumber: `0086400000000${i}`,
      eventType: j ? "REMIND" : "CREATE",
      callStartedAt: new Date(now.getTime() + j * 60000),
    };
    await prisma.callLossEvent.upsert({
      where: { callSessionId },
      create: { callSessionId, ...event },
      update: event,
    });
  }
  await prisma.ticketCallLossDetail.upsert({
    where: { ticketId: id },
    create: {
      ticketId: id,
      callSessionId: id,
      callStartedAt: now,
      calledNumber: `0086400000000${i}`,
    },
    update: { callStartedAt: now },
  });
}
await prisma.$disconnect();
