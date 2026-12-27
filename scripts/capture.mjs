import { chromium } from 'playwright';
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1120 }, deviceScaleFactor: 1 });
  await page.goto(process.env.INSPECTOR_URL || 'http://127.0.0.1:4173/');
  const settle = async () => {
    await page.waitForFunction(() => window.inspector?.snapshot().status === 'ready');
    await page.waitForTimeout(350);
  };
  await settle();
  await page.selectOption('#color', 'classification');
  const canvas = page.locator('canvas');
  await canvas.focus();
  await page.evaluate(() => window.inspector.setDetail(1.5));
  await page.waitForTimeout(200);
  await settle();
  await page.locator('#chunk-list button').nth(2).click();
  await page.locator('.fold summary').first().click();
  await page.mouse.move(900, 655);
  await page.waitForTimeout(300);
  await page.screenshot({ path: 'docs/workstation.png' });
  await page.reload();
  await page.setViewportSize({ width: 375, height: 812 });
  await settle();
  await page.screenshot({ path: 'docs/mobile.png' });
} finally {
  await browser.close();
}
