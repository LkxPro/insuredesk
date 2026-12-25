import type { Page } from "playwright";
export default async function prepare(page: Page) {
  const row = page.locator('[data-ticket-id="demo-ticket-return-11"]');
  await row.waitFor({ timeout: 8000 });
  await row.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await row.getByText("杨先生", { exact: true }).click();
  await page.getByRole("button", { name: "关闭详情", exact: true }).click({ timeout: 6000 });
  await page
    .locator('[data-ticket-id="demo-ticket-return-11"][data-returned="true"]')
    .waitFor({ timeout: 4000 });
}
