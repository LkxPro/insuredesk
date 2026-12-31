import type { Page } from "playwright";

export default async function prepare(page: Page): Promise<void> {
  const card = page.getByText("改用备用金原因").first();
  if ((await card.count()) > 0) {
    await card.scrollIntoViewIfNeeded();
    const manageBtn = card
      .locator("..")
      .locator("..")
      .getByRole("button", { name: "管理" })
      .first();
    if ((await manageBtn.count()) > 0) {
      await manageBtn.click();
      await page.waitForTimeout(400);
    }
  }
}
