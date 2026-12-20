// node tools/qa/inputRace.mjs — isolated browser profile, ephemeral Vite port.
import { createServer } from 'vite';
import puppeteer from 'puppeteer-core';
import assert from 'node:assert/strict';

const server = await createServer({ server: { host: '127.0.0.1', port: 0, open: false } });
let browser;
try {
  await server.listen();
  browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true
  });
  const failures = [];
  for (const phone of [false, true]) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    page.on('pageerror', e => failures.push(String(e.stack ?? e)));
    await page.setViewport(phone ? {width: 915, height: 412, hasTouch: true, isMobile: true} : {width: 1920, height: 1080});
    await page.goto(server.resolvedUrls.local[0] + '?seed=12345');
    await page.waitForFunction(() => window.game?.scene.isActive('MenuScene'));
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.game.scene.isActive('RunScene'));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.game.scene.getScene('RunScene').input.keyboard.enabled);
    const result = await page.evaluate(async touch => {
      const r = window.game.scene.getScene('RunScene');
      // Give the scene one robot, independent of slot luck.
      const { UnitFactory } = await import('/src/core/units/unitFactory.ts');
      const { UNITS_DATA } = await import('/src/data/units.ts');
      const unit = UnitFactory.createUnit(Object.keys(UNITS_DATA)[0], r.rng.loot);
      r.state.reserveBench.push(unit);
      r.syncUnitCards();
      if (touch) {
        // Seven identical robots. Merge #7 into #6, directly underneath #1.
        for (let i = 1; i < 7; i++) {
          r.state.reserveBench.push(UnitFactory.createUnit(unit.defId, r.rng.loot));
        }
        r.syncUnitCards();
        const bottom = r.state.reserveBench[5];
        const dragged = r.unitCards.get(r.state.reserveBench[6].instanceId);
        dragged.setPosition(r.benchSlots[5].x, r.benchSlots[5].y);
        dragged.emit('card_dropped', dragged);
        if (bottom.starRank !== 2 || unit.starRank !== 1) throw Error('Wrong bench row merged');
        // A bench replacement while the player holds the old card.
        const card = r.unitCards.get(unit.instanceId);
        card.emit('pointerdown', {wasTouch: true, positionToCamera: () => ({x: 1, y: 1})});
        r.state.reserveBench.shift();
        r.syncUnitCards();
        return await new Promise(resolve => {
          r.time.delayedCall(650, () => resolve(!card.scene));
          setTimeout(() => resolve(false), 8000);
        });
      }
      r.handleSpinClick();
      const nudges = r.state.nudgesLeft;
      const holds = r.state.holdsLeft;
      const press = key => r.input.keyboard.emit('keydown-' + key);
      press('Q');
      press('ONE');
      press('ENTER');
      const protectedSpin = r.isSpinning && r.state.phase === 'PREP' &&
        nudges === r.state.nudgesLeft && holds === r.state.holdsLeft;
      if (!protectedSpin) return false;
      await new Promise(resolve => r.time.delayedCall(1600, resolve));
      press('ENTER');
      return !r.isSpinning && r.state.phase === 'BATTLE';
    }, phone);
    if (!result) failures.push(phone ? 'Card removal interrupted rendering' : 'Keyboard changed the run mid-spin');
    await context.close();
  }
  assert.deepEqual(failures, []);
  console.log('OK: keyboard during spin, lower-row merge, touch during bench replacement');
} finally {
  await browser?.close();
  await server.close();
}
