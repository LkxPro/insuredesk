import type { Page } from "playwright";
export default async function prepare(page: Page) {
  const panel = page.getByRole("region", { name: "职场定向推送线路" });
  await panel.getByText("保单咨询", { exact: true }).first().waitFor({ timeout: 8000 });
  await panel.evaluate((el) => el.scrollIntoView({ block: "start" }));
}
