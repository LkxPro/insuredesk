import { z } from "zod";
import type { PrismaClient } from "../generated/prisma/client.ts";

const lines = z
  .array(
    z.strictObject({
      calledNumberRaw: z.string().regex(/^0086[0-9]+$/),
      skillGroup: z.string().trim().min(1),
    }),
  )
  .refine((rows) => new Set(rows.map((row) => row.calledNumberRaw)).size === rows.length);

export function readPresetLines(value: string | undefined) {
  if (!value) return [];
  try {
    return lines.parse(JSON.parse(value));
  } catch {
    throw new Error("Invalid CALL_LOSS_PRESET_LINES_JSON");
  }
}

export async function seedCallLossLines(db: PrismaClient) {
  const presetLines = readPresetLines(process.env.CALL_LOSS_PRESET_LINES_JSON);
  if (!presetLines.length) return 0;
  return db.$executeRaw`
    WITH presets AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(presetLines)}::jsonb)
        AS p("calledNumberRaw" text, "skillGroup" text)
    ), history AS (
      SELECT e."calledNumber" AS number, trim(coalesce(d."skillGroup", e.raw->>'skillGroup')) AS tag,
             min(e."receivedAt") AS seen
      FROM call_loss_events e
      JOIN presets p ON p."calledNumberRaw"=e."calledNumber"
      LEFT JOIN ticket_call_loss_details d USING ("callSessionId")
      WHERE e."callSessionId" NOT LIKE 'DEMO-%'
      GROUP BY 1,2
    )
    INSERT INTO call_loss_lines AS l
      ("calledNumberRaw","calledNumberDisplay","presetSkillGroup","skillGroups",enabled,"directedSite","firstSeenAt","lastPushAt")
    SELECT p."calledNumberRaw",substr(p."calledNumberRaw",5),p."skillGroup",
      ARRAY[p."skillGroup"] || ARRAY(
        SELECT tag FROM history h WHERE h.number=p."calledNumberRaw"
        AND tag NOT IN ('','人工客服') AND tag<>p."skillGroup" ORDER BY seen,tag
      ),false,NULL,NULL,NULL
    FROM presets p
    ON CONFLICT ("calledNumberRaw") DO UPDATE SET
      "presetSkillGroup"=excluded."presetSkillGroup",
      "calledNumberDisplay"=excluded."calledNumberDisplay",
      "skillGroups"=ARRAY(
        SELECT trim(g) FROM unnest(ARRAY[excluded."presetSkillGroup"] || l."skillGroups" || excluded."skillGroups")
          WITH ORDINALITY AS groups(g,pos)
        WHERE trim(g) NOT IN ('','人工客服') GROUP BY trim(g) ORDER BY min(pos)
      )
    WHERE l."presetSkillGroup" IS DISTINCT FROM excluded."presetSkillGroup"
       OR l."calledNumberDisplay" IS DISTINCT FROM excluded."calledNumberDisplay"
       OR l."skillGroups"[1] IS DISTINCT FROM excluded."presetSkillGroup"
       OR NOT (l."skillGroups" @> excluded."skillGroups")`;
}
