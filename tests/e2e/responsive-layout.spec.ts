import { expect, test, type Locator } from "@playwright/test";
import { mockPortalApis } from "./fixtures/portalApi";

async function expectInsideViewport(locator: Locator) {
  await expect(locator).toBeVisible();
  await expect.poll(() => locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.left >= 0 && rect.top >= 0
      && rect.right <= document.documentElement.clientWidth + 1
      && rect.bottom <= window.innerHeight + 1;
  })).toBe(true);
}

async function placeTriggerNearBottom(trigger: Locator) {
  await trigger.scrollIntoViewIfNeeded();
  await trigger.evaluate((element) => {
    window.scrollBy(0, element.getBoundingClientRect().bottom - (window.innerHeight - 64));
  });
  await expect(trigger).toBeInViewport();
}

for (const locale of ["en", "zh-CN"]) {
  test(`Studio menus fit a short 320px viewport in ${locale}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 300 });
    await page.addInitScript((value) => localStorage.setItem("workspace-ai:locale", value), locale);
    await mockPortalApis(page);
    await page.goto("/studio");

    const create = page.getByRole("button", { name: locale === "en" ? "NEW APPS" : "新建 APPS", exact: true });
    await placeTriggerNearBottom(create);
    await create.click();
    const menu = page.getByRole("menu");
    await expectInsideViewport(menu);
    await menu.getByRole("menuitem").last().focus();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(create).toBeFocused();

    const status = page.getByRole("button", { name: locale === "en" ? "All statuses" : "全部状态", exact: true });
    await placeTriggerNearBottom(status);
    await status.focus();
    await page.keyboard.press("Enter");
    const options = page.getByRole("listbox");
    await expectInsideViewport(options);
    await expect(options.getByRole("option")).toHaveCount(5);
    await options.getByRole("option").last().scrollIntoViewIfNeeded();
    await expectInsideViewport(options.getByRole("option").last());
    await page.keyboard.press("Escape");
    await expect(options).toHaveCount(0);
    await expect(status).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  });
}

test("mobile navigation remains scrollable and closes cleanly on Escape and resize", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 300 });
  await page.addInitScript(() => localStorage.setItem("workspace-ai:locale", "en"));
  await mockPortalApis(page);
  await page.goto("/studio");

  const trigger = page.locator(".portal-mobile-header button[aria-controls='portal-primary-navigation']");
  const rail = page.locator("#portal-primary-navigation");
  await expect(rail).toHaveAttribute("inert", "");
  await trigger.click();
  await expect(rail).not.toHaveAttribute("inert", "");
  const language = rail.getByRole("combobox");
  await language.focus();
  await expect(language).toBeFocused();
  await expectInsideViewport(language);
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await expect(rail).toHaveAttribute("inert", "");

  await trigger.click();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(trigger).toBeHidden();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(rail).not.toHaveAttribute("inert", "");
  await page.setViewportSize({ width: 390, height: 300 });
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(rail).toHaveAttribute("inert", "");
});
