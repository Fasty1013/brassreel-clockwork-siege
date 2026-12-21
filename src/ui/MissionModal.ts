import Phaser from 'phaser';
import { BALANCE } from '@data/balance';
import { t } from '@data/i18n';
import { SPEAKERS } from '@data/story';
import type { Mission, Route } from '@core/campaign/missions';
import { backdrop, button, card, panel, text, UI } from './ModalKit';
import { fitBox } from './TextStyles';

export function supportText(route: Route): string {
  return t(`mission.${route}.aid`, {
    shield: BALANCE.MISSION_SHIELD_PCT, damage: BALANCE.MISSION_DAMAGE_PCT,
    speed: BALANCE.MISSION_SPEED_PCT, front: BALANCE.MISSION_FRONT_PCT
  });
}

/** Radio orders appear once per act, even on profiles that have seen the story. */
export class MissionModal extends Phaser.GameObjects.Container {
  constructor(scene: Phaser.Scene, mission: Mission, choose: (route: Route) => void) {
    super(scene, 960, 520);
    scene.add.existing(this);
    this.setDepth(10400);
    backdrop(this, 0.78);
    panel(this, 1420, 830);
    const caption = { fontStyle: 'bold' };
    const center = { align: 'center', wordWrap: { width: 540 }, lineSpacing: 3 };
    card(this, -555, -272, 168, 172, true);
    const lira = scene.add.image(-555, -272, SPEAKERS.lira.portrait);
    this.add(lira.setScale(148 / Math.max(lira.width, lira.height)));
    text(this, -420, -347, t('mission.call', { wave: mission.wave }), 24, UI.TEAL, { ...caption, origin: [0, 0.5] });
    fitBox(text(this, -420, -252, t(`mission.${mission.wave}`), 32, UI.CREAM,
      { origin: [0, 0.5], wordWrap: { width: 1040 }, lineSpacing: 5 }), 1050, 128);
    text(this, 0, -123, t('mission.question'), 36, UI.GOLD, caption);
    mission.routes.forEach((route, index) => {
      const x = index ? 332 : -332;
      const accent = index ? UI.GOLD : UI.TEAL;
      card(this, x, 117, 620, 394);
      this.add(scene.add.rectangle(x, -74, 604, 5, Phaser.Display.Color.HexStringToColor(accent).color));
      this.diagram(x - 207, 19, route, accent);
      text(this, x + 82, -22, t('mission.goal', { wave: mission.wave }), 21, accent, caption);
      fitBox(text(this, x + 82, 41, t(`mission.${route}.goal`), 27, UI.CREAM,
        { ...center, wordWrap: { width: 378 } }), 384, 96);
      this.add(scene.add.rectangle(x, 103, 556, 2, 0x534764));
      text(this, x, 133, t('mission.aid', { boss: mission.boss }), 21, UI.GREEN, caption);
      fitBox(text(this, x, 180, supportText(route), 25, UI.CREAM, center), 552, 64);
      button(this, x, 259, 522, 76, t(`mission.${route}.name`), () => {
        if (this.visible) choose(route);
      }, { size: 30, color: accent }).bg.setName(route);
    });
    fitBox(text(this, 0, 360, t('mission.hint'), 24, UI.CREAM), 1300, 45);
  }

  // Coloured cells illustrate one valid arrangement.
  private diagram(x: number, y: number, route: Route, color: string): void {
    if (route === 'pumps') {
      const icon = this.scene.add.image(x, y, 'sym_wrench');
      this.add(icon.setScale(100 / Math.max(icon.width, icon.height)));
      return;
    }
    const examples = {
      tram: [5, 37], beacon: [18, 21], relay: [4, 10, 21, 35],
      breach: [6, 23, 38], shelter: [1, 16, 33]
    };
    const diagram = this.scene.add.graphics();
    this.add(diagram);
    const accent = Phaser.Display.Color.HexStringToColor(color).color;
    for (let i = 0; i < 40; i++) {
      const on = examples[route].includes(i);
      diagram.fillStyle(on ? accent : 0x54485c);
      diagram.fillRect(x - 77 + (i % 8) * 20, y - 47 + Math.floor(i / 8) * 20, 15, 15);
    }
  }
}
