import type { Page } from "playwright";

export default async function prepare(page: Page): Promise<void> {
  const select = page.getByLabel("退费归属");
  if ((await select.count()) > 0) {
    await select.selectOption("ks");
    await page.waitForLoadState("networkidle");
  }
}
