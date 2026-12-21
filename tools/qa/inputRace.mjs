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
    headless: process.env.SHOW !== '1',
    args: ['--mute-audio', '--window-size=1320,840']
  });
  const failures = [];
  for (const phone of [false, true]) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    page.on('pageerror', e => failures.push(String(e.stack ?? e)));
    await page.setViewport(phone ? {width: 915, height: 412, hasTouch: true, isMobile: true} : {width: 1280, height: 720});
    await page.goto(server.resolvedUrls.local[0] + '?seed=12345');
    await page.waitForFunction(() => window.game?.scene.isActive('MenuScene'));
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.game.scene.isActive('RunScene'));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.game.scene.getScene('RunScene').input.keyboard.enabled);
    await page.waitForFunction(() => !window.game.scene.getScene('RunScene').fieldBlocked());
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
      // Force a jam after a payout, then let a real spin finish with the right reel locked.
      const { HeatManager } = await import('/src/core/heat/heat.ts');
      const original = HeatManager.rollForJam;
      r.state.freeSpinsLeft = 0;
      r.state.economy.steam = 5;
      try {
        HeatManager.rollForJam = () => ({ isJammed: true, lockedReelIndex: 2 });
        press('SPACE');
      } finally {
        HeatManager.rollForJam = original;
      }
      if (r.isSpinning || r.state.lastSpinResult || !r.state.heldReels[2]) throw Error('Jam replayed a spin');
      const right = r.state.reelIndices[2];
      press('THREE');
      if (!r.state.heldReels[2]) throw Error('Manual release of a jammed reel');
      r.state.freeSpinsLeft = 1;
      press('SPACE');
      await new Promise(resolve => r.time.delayedCall(1600, resolve));
      if (r.isSpinning || r.state.heldReels[2] || right !== r.state.reelIndices[2]) throw Error('Spin after jam failed');
      press('ENTER');
      return !r.isSpinning && r.state.phase === 'BATTLE';
    }, phone);
    if (!result) failures.push(phone ? 'Card removal interrupted rendering' : 'Keyboard changed the run mid-spin');
    const checkModal = async name => {
      const status = () => page.evaluate(key => {
        const r = window.game.scene.getScene('RunScene');
        return [r[key]?.visible, r.state.phase, r.state.freeSpinsLeft, r.isSpinning];
      }, name);
      const before = await status();
      assert.equal(before[0], true, name + ' was not open');
      for (let i = 0; i < 3; i++) {
        await page.keyboard.press('Space');
        await page.keyboard.press('Enter');
      }
      await page.evaluate(async () => {
        const r = window.game.scene.getScene('RunScene');
        // Include a pointer action already queued when a modal opens.
        r.reelView.emit('spin_requested');
        r.handleEngageClick();
        await new Promise(resolve => r.time.delayedCall(100, resolve));
      });
      assert.deepEqual(await status(), before, 'Input reached the game under ' + name);
    };
    if (phone) {
      // Reproduce an OS restart while a real 3-star evolution choice is pending.
      await page.evaluate(async () => {
        const r = window.game.scene.getScene('RunScene');
        const { UnitFactory } = await import('/src/core/units/unitFactory.ts');
        const pair = [1, 2].map(() => UnitFactory.createUnit('unit_cog_knight', r.rng.loot, {customStarRank: 2}));
        r.state.reserveBench = pair;
        r.syncUnitCards();
        r.tryMerge(pair[0].instanceId, pair[1].instanceId);
        r.syncUnitCards();
        if (!r.evolutionModal.visible) throw Error('No evolution offered');
        window.dispatchEvent(new Event('pagehide'));
      });
      await page.reload();
      await page.waitForFunction(() => window.game?.scene.isActive('MenuScene'));
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => window.game.scene.isActive('RunScene'));
      await checkModal('evolutionModal');
    } else {
      await page.evaluate(() => {
        const r = window.game.scene.getScene('RunScene');
        r.scene.restart();
      });
      await page.waitForFunction(() => window.game.scene.getScene('RunScene').state.phase === 'PREP');
      // Force T, Space and Enter into one frame, regardless of the monitor's refresh rate.
      await page.evaluate(() => {
        const r = window.game.scene.getScene('RunScene');
        for (const [code, keyCode] of [['KeyT', 84], ['Space', 32], ['Enter', 13]]) {
          for (const type of ['keydown', 'keyup']) {
            const event = new KeyboardEvent(type, { code, bubbles: true });
            Object.defineProperty(event, 'keyCode', { value: keyCode });
            window.dispatchEvent(event);
          }
        }
        if (!r.skillTreeModal.visible || r.isSpinning || r.state.freeSpinsLeft !== 3 || r.state.phase !== 'PREP') {
          throw Error('Keyboard queue replayed a shortcut within a frame');
        }
      });
      await page.waitForFunction(() => window.game.scene.getScene('RunScene').skillTreeModal.visible);
      await checkModal('skillTreeModal');
      await page.keyboard.press('KeyT');
      await page.waitForFunction(() => !window.game.scene.getScene('RunScene').skillTreeModal.visible);
      await page.evaluate(async () => {
        const r = window.game.scene.getScene('RunScene');
        const { UnitFactory } = await import('/src/core/units/unitFactory.ts');
        const { UNITS_DATA } = await import('/src/data/units.ts');
        const choices = Object.keys(UNITS_DATA).filter(id => UNITS_DATA[id].faction === 'legendary');
        const prize = UnitFactory.createUnit(choices[0], r.rng.loot, {customStarRank: 3});
        r.state.reserveBench.push(prize);
        r.state.pendingJackpot = {unitId: prize.instanceId, choices};
        r.offerJackpotChoice();
      });
      await checkModal('jackpotModal');
    }
    await context.close();
  }
  assert.deepEqual(failures, []);
  console.log('OK: keyboard during spin, jam recovery, lower-row merge, touch during bench replacement, evolution reload, skill tree and jackpot input');
} finally {
  await browser?.close();
  await server.close();
}
