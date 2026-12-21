// SHOW=1 node tools/qa/missionFlow.mjs opens the test browser on screen.
// Jump between chapters, but play each mission battle with the normal scene and renderer.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';

const output = 'coverage/qa';
const visible = process.env.SHOW === '1';
const server = await createServer({ server: { host: '127.0.0.1', port: 0, open: false } });
const failures = [];
let browser;
try {
  await mkdir(output, { recursive: true });
  await server.listen();
  browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: !visible,
    args: ['--mute-audio', '--window-size=1320,840']
  });
  for (const mode of ['desktop', 'phone']) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const phone = mode === 'phone';
    await page.setViewport(phone ? { width: 915, height: 412, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }
      : { width: 1280, height: 720 });
    page.on('pageerror', e => { failures.push(e.stack); console.error(e); });
    const shot = async name => {
      await delay(visible ? 1150 : 350);
      await page.screenshot({ path: output + '/' + mode + '-' + name + '.png' });
    };
    const enterRun = async () => {
      await page.waitForFunction(() => window.game?.scene.isActive('MenuScene'));
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => window.game.scene.isActive('RunScene'));
      await page.evaluate(() => { window.run = window.game.scene.getScene('RunScene'); });
      if (await page.evaluate(() => !window.run.input.keyboard.enabled)) await page.keyboard.press('Escape');
      await delay(550);
    };
    await page.goto(server.resolvedUrls.local[0] + '?seed=501');
    await enterRun();
    for (const wave of [3, 13, 23]) {
      await page.evaluate(async n => {
        const { UnitFactory } = await import('/src/core/units/unitFactory.ts');
        const r = window.run;
        const s = r.state;
        // Fixture: bypass unrelated waves, give enough HP to survive even the late chapter.
        s.waveNumber = n - 1;
        s.phase = 'SHOP';
        s.boilerHp = s.maxBoilerHp = 100;
        s.deployedUnits = [0, 1, 2, 3, 4].map(row => {
          const u = UnitFactory.createUnit('unit_cog_knight', r.rng.loot, { customStarRank: 3 });
          u.deployedSlot = { row, col: 6 };
          return u;
        });
        r.shopView.emit('close_shop');
      }, wave);
      await page.waitForFunction(() => window.run.missionModal?.visible);
      await page.keyboard.press('Space');
      await page.keyboard.press('Enter');
      await shot('mission-' + wave);
      const { x, y, route } = await page.evaluate(right => {
        const r = window.run;
        if (r.state.phase !== 'PREP' || r.isSpinning) throw Error('Field input reached through modal');
        const m = r.missionModal;
        const button = m.list.filter(o => o.input?.enabled && o.name)[Number(right)];
        const cam = r.cameras.main;
        const pos = cam.matrix.transformPoint(m.x + button.x - cam.scrollX, m.y + button.y - cam.scrollY);
        const rect = window.game.canvas.getBoundingClientRect();
        return {
          x: rect.left + pos.x / window.game.scale.width * rect.width,
          y: rect.top + pos.y / window.game.scale.height * rect.height,
          route: button.name
        };
      }, phone);
      console.log(mode, wave, route, 'at', x, y);
      if (phone) await page.touchscreen.tap(x, y);
      else await page.mouse.click(x, y);
      await page.waitForFunction(() => !window.run.missionModal, {timeout: 5000}).catch(async e => {
        console.error(await page.evaluate(() => {
          const r = window.run;
          const p = r.input.activePointer;
          return [p.x,p.y,p.worldX,p.worldY,r.cameras.main.worldView,window.game.canvas.getBoundingClientRect().toJSON(),
            r.input.hitTestPointer(p).map(o=>[o.type,o.name,o.x,o.y])];
        }));
        throw e;
      });
      if (wave === 3) {
        await page.reload();
        await enterRun();
        assert.equal(await page.evaluate(() => window.run.missionModal?.visible ?? false), false);
      }
      assert.equal(await page.evaluate(n => window.run.state.missions[n].route, wave), route);
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => window.run.state.phase === 'BATTLE');
      await page.keyboard.press('Digit4');
      await page.waitForFunction(() => window.run.state.phase === 'RESULT', { timeout: 60000 });
      await shot('outcome-' + wave);
      const success = await page.evaluate(n => window.run.state.missions[n].success, wave);
      // The same formation deliberately misses two of the three phone objectives.
      assert.equal(success, !phone || wave === 13);
      console.log(mode, 'wave', wave, route, success ? 'support earned' : 'no support (expected)');
      await page.keyboard.press('Space');
      await page.waitForFunction(() => window.run.state.phase === 'SHOP');
    }
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.run.state.waveNumber === 24);
    await page.keyboard.press('KeyK');
    await page.waitForFunction(() => window.run.campaignMap.visible);
    await shot('map');
    await context.close();
  }
  assert.deepEqual(failures, []);
  console.log('OK: all six routes, input protection, reload and map');
} finally {
  await browser?.close();
  await server.close();
}
