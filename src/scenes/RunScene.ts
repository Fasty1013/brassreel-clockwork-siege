import Phaser from 'phaser';
import { UISkin } from '../art/ui/UISkin';
import { RunState, RunStateManager } from '@core/state/RunState';
import { RunReducer } from '@core/state/reducer';
import { RngStreams, PrngManager } from '@core/prng/prngManager';
import { EventBus } from '@core/events/events';
import { HUD } from '@ui/HUD';
import { ReelView } from '@ui/ReelView';
import { GridView } from '@ui/GridView';
import { UnitCard } from '@ui/UnitCard';
import { Tooltip } from '@ui/Tooltip';
import { ShopView } from '@ui/ShopView';
import { EvolutionModal } from '@ui/EvolutionModal';
import { CoreDraftModal } from '@ui/CoreDraftModal';
import { GADGETS_DATA } from '@data/gadgets';
import { ENEMIES_DATA } from '@data/enemies';
import { UNITS_DATA } from '@data/units';
import { BALANCE } from '@data/balance';
import { ReelManager } from '@core/reels/reels';
import { SoundManager } from '../audio/SoundManager';
import { MetaManager } from '@core/meta/metaManager';
import { SmeltManager } from '@core/smelt/smelt';
import { SkillManager } from '@core/skills/skills';
import { GadgetManager } from '@core/gadgets/gadgets';
import { CampaignManager } from '@core/campaign/campaign';
import { bossSupport, meetsObjective, missionAt } from '@core/campaign/missions';
import { MissionModal, supportText } from '@ui/MissionModal';
import { bindShortcut } from '@ui/shortcut';
import { CHAPTERS, STORY_SCENES, WAVE_LINES, chapterForWave } from '@data/story';
import { DialogueModal } from '@ui/DialogueModal';
import { fitBox, keyHint } from '@ui/TextStyles';
import { fitCamera, FULL_W, sideMargin, type View } from '@ui/Display';
import { RunSave } from '@core/state/runSave';
import { JackpotModal } from '@ui/JackpotModal';
import { EconomyManager } from '@core/economy/economy';
import { CoreEffects } from '@core/cores/coreEffects';
import { MUTATIONS_DATA } from '@data/mutations';
import { EnemyEvolution } from '@core/waves/enemyEvolution';
import { SkillTreeModal } from '@ui/SkillTreeModal';
import { InfoTip } from '@ui/InfoTip';
import { t } from '@data/i18n';
import { CampaignMapModal } from '@ui/CampaignMapModal';
import { ACTS, WAVES_PER_ACT } from '@data/acts';
import { WAVES_DATA } from '@data/waves';
import { AnimationFX } from '../fx/AnimationFX';
import { SteampunkAtmosphere } from '../fx/SteampunkAtmosphere';
import { ParticleKit } from '../presentation/ParticleKit';
import { SpriteForge } from '../art/forge/SpriteForge';
import { BASE_TILE_W, BG_SCALE, ensureBackdrop } from '../art/environment/actBackdrops';
import { fieldScale, playAttack as playForgeAttack, playLoop } from '../art/forge/play';

interface EnemyVisual {
  container: Phaser.GameObjects.Container;
  sprite: Phaser.GameObjects.Sprite;
  hpBarFill: Phaser.GameObjects.Rectangle;
  hpW: number;
  key: string;
  flying: boolean;
  lastX: number;
  attackingUntil: number;
  /** height of the visible body in screen px (for hit/float text placement) */
  bodyH: number;
  /** extra x while walking in from the right edge of a wide battlefield (eases to 0) */
  enter: number;
}

/** Feet of a combatant sit this far below the tile centre. */
const FOOT_DY = 26;

/** Part of the design the run needs: the HUD at the top to the battle window's bottom edge. */
const RUN_VIEW: View = { x0: 0, x1: 1920, y0: 8, y1: 1008 };

export class RunScene extends Phaser.Scene {
  /** 9-digit numeric seed from the browser's crypto RNG. */
  private static randomSeed(): string {
    const buf = new Uint32Array(1);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(buf);
    else buf[0] = Math.floor(Math.random() * 0xffffffff);
    return String(100000000 + (buf[0] % 900000000));
  }

  public state!: RunState;
  public rng!: RngStreams;
  public eventBus!: EventBus;

  // UI & FX Components
  public hud!: HUD;
  public reelView!: ReelView;
  public gridView!: GridView;
  public tooltip!: Tooltip;
  public shopView!: ShopView;
  public evolutionModal!: EvolutionModal;
  public coreDraftModal!: CoreDraftModal;
  public skillTreeModal!: SkillTreeModal;
  public atmosphere!: SteampunkAtmosphere;

  // Cards & Visuals
  private unitCards: Map<string, UnitCard> = new Map();
  private enemyVisuals: Map<string, EnemyVisual> = new Map();
  private benchSlots: { x: number; y: number }[] = [];
  private benchTitle?: Phaser.GameObjects.Text;
  /** Regulator parts recovered during this run (lit in the top-left gauge) */
  private partsThisRun: string[] = [];
  private jackpotModal: JackpotModal | null = null;
  private missionModal: MissionModal | null = null;
  private inspectionResult = '';
  /** started with «Продолжить забег» from a run saved on the device */
  private resumeRequested = false;
  private resumed = false;
  private partIcons: Phaser.GameObjects.Image[] = [];
  private lastWaveReward = 0;
  private battleBg!: Phaser.GameObjects.Image;
  /** How far the shown area reaches past the 1920 design on each side (wide screens); set in create(). */
  private margin = 0;
  /** Battlefield growth per side (multiple of 4: the ×4 art stays pixel-exact) and its art layout. */
  private fieldGrow = 0;
  private fieldTileW = BASE_TILE_W;

  // Controls
  private spinButton?: Phaser.GameObjects.Rectangle;
  private spinButtonText?: Phaser.GameObjects.Text;
  private nudgeButtonText?: Phaser.GameObjects.Text;
  private engageButton!: Phaser.GameObjects.Rectangle;
  private engageIcon!: Phaser.GameObjects.Image;
  private engageButtonText!: Phaser.GameObjects.Text;
  private speedButton!: Phaser.GameObjects.Rectangle;
  private speedButtonText!: Phaser.GameObjects.Text;
  private waveInfoText!: Phaser.GameObjects.Text;

  // Slotbound Presentation Elements
  /** campaign ribbon: act label, one pip per wave of the act, wave counter */
  private campaignActText!: Phaser.GameObjects.Text;
  private campaignWaveText!: Phaser.GameObjects.Text;
  private campaignPips: { box: Phaser.GameObjects.Rectangle; mark: Phaser.GameObjects.Text }[] = [];
  private campaignMap!: CampaignMapModal;
  private speechBubbleText!: Phaser.GameObjects.Text;
  private skullBtnPulseTween: Phaser.Tweens.Tween | null = null;

  // Boss & Inspection Overlays
  private bossBarContainer!: Phaser.GameObjects.Container;
  private bossBarFill!: Phaser.GameObjects.Rectangle;
  private bossBarText!: Phaser.GameObjects.Text;
  private inspectionBanner!: Phaser.GameObjects.Container;
  /** scouting line: the enemy mutations of the coming wave */
  private scoutBanner!: Phaser.GameObjects.Container;
  private scoutText!: Phaser.GameObjects.Text;
  private inspectionText!: Phaser.GameObjects.Text;

  // Wave Result Modal
  private waveResultContainer!: Phaser.GameObjects.Container;
  private waveResultText!: Phaser.GameObjects.Text;

  // Timing & state
  private speedMultiplier = 1;
  private combatAccumulator = 0;
  private isSpinning = false;

  constructor() {
    super('RunScene');
  }

  /** `{ resume: true }`: continue the run saved on the device (RunSave) instead of a new one. */
  public init(data?: { resume?: boolean }): void {
    this.resumeRequested = Boolean(data?.resume);
  }

  public create(): void {
    // the run fills y 8..1008: on wide screens it is shown that much larger (no empty strip below)
    fitCamera(this, RUN_VIEW);
    // wide screens: the slot machine and reserve keep to the left edge, the battle buttons to the
    // right one, and the battlefield grows into the space between: its columns get wider
    const m = Math.max(0, sideMargin(this));
    this.margin = m;
    const grow = Math.floor(m / 4) * 4;
    this.fieldGrow = grow;
    this.fieldTileW = BASE_TILE_W + Math.floor(grow / 4 / 4);
    // 1. Initialize deterministic run state & PRNG
    // Fresh random seed every run (the core stays deterministic for a given seed).
    // `?seed=12345` in the URL replays a specific run.
    const saved = this.resumeRequested ? RunSave.load() : null;
    if (saved) {
      // a run kept on the device (the app was closed between waves)
      const restored = RunSave.restore(saved);
      this.state = restored.state;
      this.rng = restored.rng;
      this.partsThisRun = restored.parts;
      this.resumed = true;
    } else {
      const urlSeed = new URLSearchParams(window.location.search).get('seed');
      const seed = urlSeed && /^\d+$/.test(urlSeed) ? urlSeed : RunScene.randomSeed();
      this.state = RunStateManager.createInitialState(seed);
      const meta = MetaManager.load();
      MetaManager.applyMetaToRun(this.state, meta);
      this.state.threat = CampaignManager.activeThreat(meta);
      this.partsThisRun = [];
      this.rng = PrngManager.createStreams(seed);
      this.resumed = false;
      RunSave.clear();
    }
    this.eventBus = new EventBus();
    this.watchAppBackground();

    // Reset collections (the scene object outlives a restart; its windows do not)
    this.jackpotModal = null;
    this.missionModal = null;
    this.inspectionResult = '';
    this.unitCards.clear();
    this.enemyVisuals.clear();
    this.benchSlots = [];
    this.speedMultiplier = 1;
    this.combatAccumulator = 0;
    this.isSpinning = false;

    // Audio init & ambient hum
    SoundManager.getInstance().init();
    SoundManager.getInstance().startAmbientHum();

    // 2. Build Stone Shell & Grand Meadow Battle Window (matching Reference Slotbound)
    this.add.rectangle(960, 540, FULL_W, 1080, 0x110e17);

    // Battle Window positioned at x: 1176, y: 540 (width 1416, height 924)
    const winX = 1176;
    const winY = 540;
    const winW = 1416 + 2 * grow;
    const winH = 924;

    // Meadow Backdrop
    // Act backdrop, painted at native res and shown at an exact ×4
    this.battleBg = this.add.image(winX, winY, 'bg_meadow_day');
    this.showBackdrop(this.state.actNumber);

    // Parchment/Brass Window Frame
    // nine-slice: the corner brackets keep their size when the window is wider than ×3 of the art
    this.add.nineslice(winX, winY, 'ui_window_frame', undefined, winW / 3, winH / 3, 24, 24, 24, 24).setScale(3);

    // Top Wave Ribbon Banner
    // where the run is in the campaign (click → campaign map)
    this.createWaveRibbon(winX + 125, 114);
    this.createScoutBanner(winX + 125, 150);

    // Foreman Cogsworth in arch niche
    this.createForemanGuide(540 - grow, 138);

    // 3. Mount Sub-Views & Presentation Components
    this.hud = new HUD(this, m);
    this.reelView = new ReelView(this, 224 - m, 460);
    this.gridView = new GridView(this, 560 - grow, 580, this.fieldTileW * BG_SCALE);
    this.tooltip = new Tooltip(this);
    this.shopView = new ShopView(this);
    this.evolutionModal = new EvolutionModal(this);
    this.coreDraftModal = new CoreDraftModal(this);

    // Set initial reel view grid
    const initialGrid = ReelManager.extractGrid(this.state.reelStrips, this.state.reelIndices);
    this.reelView.setGrid(initialGrid);

    // 4. Create Bench Area (Vernak under Slot Machine)
    this.createBenchArea();

    // 5. Create Slot Machine Controls
    this.createSlotControls();

    // 6. Create Battle Controls (Round Skull Valve Button)
    this.createBattleControls();

    // 7. Create Boss Bar & Inspection Overlays
    this.createSpecialWaveOverlays();

    // 8. Create Wave Victory Overlay
    this.createWaveResultOverlay();

    // 9. Wire Event Listeners
    this.wireEvents();

    // 10. Desktop Keyboard Controls & Hotkeys
    this.setupKeyboardShortcuts();

    // Initial HUD & View update
    this.refreshHUD();
    this.syncUnitCards();

    this.setupSkillTree();
    this.setupCampaignAndMenu();
    this.setupInfoTips();

    this.createRegulatorGauge();

    // pixel-art 9-slice skin for every framed panel/button in the scene
    UISkin.install(this);

    this.refreshStoryPlate();
    if (this.resumed) {
      this.reelView.updateHolds(this.state.heldReels);
      this.refreshScout();
      this.restoreChoices();
      this.showFloatingText(960, 360, `Забег продолжен: волна ${this.state.waveNumber}`, '#ffd166');
    } else {
      this.playStory(CHAPTERS[0].intro);
    }
    this.saveRun();
  }

  private restoreChoices(): void {
    const id = this.state.pendingEvolutionUnitId;
    const robot = id && [...this.state.deployedUnits, ...this.state.reserveBench].find(u => u.instanceId === id);
    if (robot) {
      const def = UNITS_DATA[robot.defId];
      if (def?.evolutionBranchA && def.evolutionBranchB) {
        this.evolutionModal.showEvolution(robot.instanceId, def.evolutionBranchA, def.evolutionBranchB, robot.starRank);
      }
    }
    this.offerJackpotChoice();
    this.offerMission();
  }

  private offerMission(): void {
    const wave = this.state.waveNumber;
    const mission = missionAt(wave);
    if (!mission || this.state.missions?.[wave]) return;
    this.hideHints();
    this.missionModal = new MissionModal(this, mission, route => {
      RunReducer.dispatch(this.state, { type: 'CHOOSE_ROUTE', route }, this.rng, this.eventBus);
      this.missionModal?.destroy();
      this.missionModal = null;
      SoundManager.getInstance().playButtonClick();
      this.refreshMissionPlate();
      this.saveRun();
    });
  }

  private refreshMissionPlate(): void {
    if (this.state.phase !== 'PREP') return;
    const order = this.state.missions?.[this.state.waveNumber];
    const support = bossSupport(this.state);
    if (order) {
      const route = order.route;
      const status = route === 'pumps' ? 'accepted' : meetsObjective(this.state, route) ? 'ready' : 'wait';
      this.speechBubbleText.setText(t('mission.' + status) + '\n' + t(`mission.${route}.goal`));
    } else if (support) {
      this.speechBubbleText.setText(t(`mission.${support}.return`) + '\n' + supportText(support));
    }
  }

  /** Jackpot: let the player swap the summoned legendary for another (state.pendingJackpot). */
  private offerJackpotChoice(): void {
    const pending = this.state.pendingJackpot;
    if (!pending) return;
    const current = [...this.state.reserveBench, ...this.state.deployedUnits].find((u) => u.instanceId === pending.unitId);
    if (!current) {
      this.state.pendingJackpot = undefined;
      return;
    }
    this.hideHints();
    if (!this.jackpotModal) {
      this.jackpotModal = new JackpotModal(this);
      this.jackpotModal.on('jackpot_selected', (defId: string) => {
        RunReducer.dispatch(this.state, { type: 'CHOOSE_JACKPOT', defId }, this.rng, this.eventBus);
        SoundManager.getInstance().playSmelt();
        this.syncUnitCards();
        this.refreshHUD();
        this.saveRun();
      });
    }
    this.jackpotModal.showChoices(pending.choices, current.defId);
  }

  /** A window opens over the field: robot cards and hints under it go away. */
  private hideHints(): void {
    this.tooltip?.hide();
    InfoTip.of(this).hideNow();
  }

  /** Keep the run on the device (between waves only; see RunSave). */
  private saveRun(): void {
    RunSave.save(this.state, this.rng, this.partsThisRun);
  }

  /** Phones close apps in the background: save the run when the game is hidden. */
  private watchAppBackground(): void {
    const onHidden = (): void => {
      if (document.visibilityState === 'hidden') this.saveRun();
    };
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', this.saveRunListener);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', this.saveRunListener);
    });
  }

  private readonly saveRunListener = (): void => this.saveRun();

  // ------------------------------------------------------------ campaign

  /**
   * Plays a story scene the first time it comes up on this profile
   * (later it can be re-read in the campaign chronicle).
   */
  private playStory(sceneId: string, onDone: () => void = () => undefined): void {
    const story = STORY_SCENES[sceneId];
    const meta = MetaManager.load();
    if (!story || CampaignManager.seen(meta, sceneId)) {
      onDone();
      return;
    }
    CampaignManager.markSeen(meta, sceneId);
    MetaManager.save(meta);
    DialogueModal.play(this, story, onDone);
  }

  /** Speech plate: chapter, wave and a radio line for this wave. */
  private refreshStoryPlate(): void {
    const wave = this.state.waveNumber;
    const chapter = chapterForWave(wave);
    this.speechBubbleText?.setText(`${chapter.title} · волна ${wave}/30\n${WAVE_LINES[wave - 1] ?? ''}`);
    this.refreshScout();
    this.refreshMissionPlate();
  }

  /** Scouting line under the campaign ribbon; hover it for what each mutation does and how to beat it. */
  /** Act backdrop at ×4, painted for this battle window (wider, with wider columns, on wide screens). */
  private showBackdrop(act: number): void {
    const key = ensureBackdrop(this.textures, act, this.fieldGrow / BG_SCALE, this.fieldTileW);
    this.battleBg.setTexture(key).setScale(BG_SCALE);
  }

  private createScoutBanner(x: number, y: number): void {
    this.scoutBanner = this.add.container(x, y);
    const bg = this.add.rectangle(0, 0, 560, 26, 0x2a1418);
    bg.setStrokeStyle(2, 0x7a1f2b);
    this.scoutText = this.add.text(0, 0, '', { fontSize: '15px', color: '#ffb4a2', fontStyle: 'bold' }).setOrigin(0.5);
    this.scoutBanner.add([bg, this.scoutText]);
    this.scoutBanner.setDepth(150);
    InfoTip.of(this).attach(bg, t('mutation.scout'), () => {
      const plan = this.state.evolution;
      if (!plan || plan.mutations.length === 0) return t('mutation.none');
      const lines = plan.mutations.map((m) => {
        const def = MUTATIONS_DATA[m.id];
        const key = Object.keys(def.params)[0];
        const v = EnemyEvolution.param(m, key);
        const shown = key.endsWith('Pct') ? Math.round(v * 100) : v;
        const adapted = plan.adaptedTo.includes(m.id) ? ` (${t('mutation.adapted')})` : '';
        return `${def.badge} ${t(def.nameKey)} ${'I'.repeat(m.tier)}${adapted}: ${t(def.descKey, { p: shown })}\n   → ${t(def.counterKey)}`;
      });
      return [...lines, t('mutation.chance', { p: Math.round(plan.chance * 100) })].join('\n');
    });
    this.scoutBanner.setVisible(false);
  }

  private refreshScout(): void {
    if (!this.scoutBanner) return;
    const plan = this.state.evolution;
    if (!plan || plan.mutations.length === 0 || this.state.phase === 'BATTLE') {
      this.scoutBanner.setVisible(false);
      return;
    }
    const names = plan.mutations
      .map((m) => `${MUTATIONS_DATA[m.id].badge} ${t(MUTATIONS_DATA[m.id].nameKey)} ${'I'.repeat(m.tier)}${plan.adaptedTo.includes(m.id) ? '!' : ''}`)
      .join(' · ');
    this.scoutText.setText(`РАЗВЕДКА: ${names} · ${t('mutation.chance', { p: Math.round(plan.chance * 100) })}`);
    this.scoutBanner.setVisible(true);
  }

  /** Top-left gauge: the three parts of the Great Regulator, lit when recovered in this run. */
  private createRegulatorGauge(): void {
    const x0 = 40 - this.margin;
    const y = 30;
    const label = this.add.text(x0, y, 'РЕГУЛЯТОР', { fontSize: '17px', color: '#ffd166' }).setOrigin(0, 0.5);
    this.partIcons = CHAPTERS.map((c, i) => {
      const img = this.add.image(x0 + label.width + 30 + i * 44, y, c.part.icon).setScale(1.5);
      return img;
    });
    const tipZone = this.add.zone(x0 + 120, y, 260, 44).setOrigin(0.5);
    InfoTip.of(this).attach(tipZone, 'Великий Регулятор', () => {
      const lines = CHAPTERS.map((c) => {
        const got = this.partsThisRun.includes(c.part.id);
        return `${got ? '■' : '□'} ${c.part.name} — ${c.boss} (${c.place})`;
      });
      return `Цель кампании: вернуть три части Регулятора и запустить часы города.\n\n${lines.join('\n')}`;
    });
    this.refreshRegulatorGauge();
  }

  private refreshRegulatorGauge(): void {
    CHAPTERS.forEach((c, i) => {
      const got = this.partsThisRun.includes(c.part.id);
      this.partIcons[i]?.setAlpha(got ? 1 : 0.28);
    });
  }

  /** A chapter boss fell: light the part, save it to the campaign, show the outro. */
  private onBossDefeated(act: number, onDone: () => void = () => undefined): void {
    const meta = MetaManager.load();
    const result = CampaignManager.recordBossDefeat(meta, act);
    MetaManager.save(meta);
    if (!this.partsThisRun.includes(result.chapter.part.id)) this.partsThisRun.push(result.chapter.part.id);
    this.refreshRegulatorGauge();

    const icon = this.partIcons[act - 1];
    if (icon) {
      this.tweens.add({ targets: icon, scale: 2.4, duration: 260, yoyo: true, ease: 'Back.easeOut' });
    }
    const reward = result.firstTime ? `  (впервые: +${result.reward} очищ. шестерней)` : '';
    this.showFloatingText(960, 360, `★ ${result.chapter.part.name} возвращён в Регулятор!${reward}`, '#ffd166');
    this.playStory(result.chapter.outro, onDone);
  }

  private choosing(): boolean {
    return Boolean(this.missionModal || this.evolutionModal.visible || this.jackpotModal?.visible ||
      this.coreDraftModal.visible || DialogueModal.isBusy());
  }

  private fieldBlocked(): boolean {
    return this.choosing() || this.skillTreeModal.visible || this.campaignMap.visible;
  }

  private setupKeyboardShortcuts(): void {
    if (!this.input || !this.input.keyboard) return;

    // Fullscreen: F or F11
    bindShortcut(this, 'keydown-F', () => {
      this.scale.toggleFullscreen();
    });
    bindShortcut(this, 'keydown-F11', event => {
      if (event && event.preventDefault) event.preventDefault();
      this.scale.toggleFullscreen();
    });

    // Mute: M
    bindShortcut(this, 'keydown-M', () => {
      SoundManager.getInstance().toggleMute();
      this.refreshHUD();
    });

    // Pointer backdrops do not stop keyboard events from reaching the field below them.
    const onFieldKey = (event: string, action: () => void): void => {
      bindShortcut(this, event, () => {
        if (!this.fieldBlocked()) action();
      });
    };
    // Space: Spin in PREP, advance in RESULT / SHOP
    onFieldKey('keydown-SPACE', () => {
      if (this.state.phase === 'PREP') {
        this.handleSpinClick();
      } else if (this.state.phase === 'RESULT' && this.waveResultContainer.visible) {
        this.waveResultContainer.setVisible(false);
        this.openShop();
      } else if (this.state.phase === 'SHOP') {
        this.shopView.emit('close_shop');
      }
    });

    // Enter: Engage battle in PREP, next wave in SHOP
    onFieldKey('keydown-ENTER', () => {
      if (this.state.phase === 'PREP') {
        this.handleEngageClick();
      } else if (this.state.phase === 'SHOP') {
        this.shopView.emit('close_shop');
      }
    });

    // Keys 1, 2, 3: Hold reels in PREP; Speed 1x, 2x, 4x in BATTLE
    onFieldKey('keydown-ONE', () => {
      if (this.state.phase === 'PREP') {
        this.toggleHoldReel(0);
      } else if (this.state.phase === 'BATTLE') {
        this.speedMultiplier = 1;
        this.speedButtonText.setText('СКОРОСТЬ: 1×');
      }
    });
    onFieldKey('keydown-TWO', () => {
      if (this.state.phase === 'PREP') {
        this.toggleHoldReel(1);
      } else if (this.state.phase === 'BATTLE') {
        this.speedMultiplier = 2;
        this.speedButtonText.setText('СКОРОСТЬ: 2×');
      }
    });
    onFieldKey('keydown-THREE', () => {
      if (this.state.phase === 'PREP') {
        this.toggleHoldReel(2);
      }
    });
    onFieldKey('keydown-FOUR', () => {
      if (this.state.phase === 'BATTLE') {
        this.speedMultiplier = 4;
        this.speedButtonText.setText('СКОРОСТЬ: 4×');
      }
    });

    // Keys Q, W, E: Nudge reels in PREP
    onFieldKey('keydown-Q', () => {
      if (this.state.phase === 'PREP' && this.state.nudgesLeft > 0) {
        this.nudgeReel(0, 1);
      }
    });
    onFieldKey('keydown-W', () => {
      if (this.state.phase === 'PREP' && this.state.nudgesLeft > 0) {
        this.nudgeReel(1, 1);
      }
    });
    onFieldKey('keydown-E', () => {
      if (this.state.phase === 'PREP' && this.state.nudgesLeft > 0) {
        this.nudgeReel(2, 1);
      }
    });

    // Key V: Emergency Valve in BATTLE
    onFieldKey('keydown-V', () => {
      if (this.state.phase === 'BATTLE' && this.state.combatState && !this.state.combatState.valveUsed) {
        RunReducer.dispatch(this.state, { type: 'USE_VALVE', choice: 'slow' }, this.rng, this.eventBus);
      }
    });

    // Key P: Pause toggle in BATTLE
    onFieldKey('keydown-P', () => {
      if (this.state.phase === 'BATTLE') {
        this.speedMultiplier = this.speedMultiplier === 0 ? 1 : 0;
        this.speedButtonText.setText(this.speedMultiplier === 0 ? 'ПАУЗА ❚❚' : `СКОРОСТЬ: ${this.speedMultiplier}×`);
      }
    });
  }

  private toggleHoldReel(reelIndex: number): void {
    if (this.isSpinning || this.fieldBlocked()) return;
    RunReducer.dispatch(this.state, { type: 'HOLD_REEL', reelIndex }, this.rng, this.eventBus);
    this.reelView.updateHolds(this.state.heldReels);
    this.refreshHUD();
  }

  private nudgeReel(reelIndex: number, direction: 1 | -1): void {
    if (this.isSpinning || this.fieldBlocked()) return;
    RunReducer.dispatch(this.state, { type: 'NUDGE_REEL', reelIndex, direction }, this.rng, this.eventBus);
    const grid = ReelManager.extractGrid(this.state.reelStrips, this.state.reelIndices);
    this.reelView.setGrid(grid);
    this.refreshHUD();
  }

  /** Campaign ribbon: «АКТ 1» · ten pips for the act's waves (★ boss, ⚙ inspection) · «ВОЛНА 3/30». */
  private createWaveRibbon(x: number, y: number): void {
    const W = 560;
    const ribbonBg = this.add.rectangle(x, y, W, 46, 0x231d2c);
    ribbonBg.setStrokeStyle(2, 0x3d3047);
    ribbonBg.setInteractive({ useHandCursor: true });
    ribbonBg.on('pointerover', () => ribbonBg.setStrokeStyle(2, 0xd4a373));
    ribbonBg.on('pointerout', () => ribbonBg.setStrokeStyle(2, 0x3d3047));
    ribbonBg.on('pointerdown', () => this.openCampaignMap());

    this.campaignActText = this.add.text(x - W / 2 + 14, y, 'АКТ 1', {
      fontSize: '18px', color: '#ffd166', fontStyle: 'bold'
    }).setOrigin(0, 0.5);
    this.campaignWaveText = this.add.text(x + W / 2 - 14, y, 'ВОЛНА 1/30', {
      fontSize: '18px', color: '#f4ecd8', fontStyle: 'bold'
    }).setOrigin(1, 0.5);
    // the ten pips take the middle of the ribbon: the labels keep to the ends
    fitBox(this.campaignActText, 112, 40);
    fitBox(this.campaignWaveText, 124, 40);

    this.campaignPips = [];
    const step = 28;
    const startX = x - ((WAVES_PER_ACT - 1) * step) / 2 - 6;
    for (let i = 0; i < WAVES_PER_ACT; i++) {
      const box = this.add.rectangle(startX + i * step, y, 22, 22, 0x15121b);
      box.setStrokeStyle(2, 0x534764);
      const mark = this.add.text(startX + i * step, y, '', { fontSize: '15px', color: '#f4ecd8', fontStyle: 'bold' }).setOrigin(0.5);
      this.campaignPips.push({ box, mark });
    }

    InfoTip.of(this).attach(ribbonBg, 'Кампания', () => {
      const wave = this.state.waveNumber;
      const act = ACTS[Math.ceil(wave / WAVES_PER_ACT) - 1] ?? ACTS[ACTS.length - 1];
      const def = WAVES_DATA[wave - 1];
      return `Акт ${act.act} из ${ACTS.length}: ${act.name}. Волна ${wave} из ${WAVES_DATA.length}` +
        (def ? ` — «${t(def.titleKey)}».` : '.') +
        `\nКвадраты — волны этого акта: ★ босс, ⚙ инспекция ОТК.\nНажмите, чтобы открыть карту всей кампании (клавиша K).`;
    });
  }

  /** Paints the campaign ribbon for the current wave. */
  private refreshCampaignRibbon(): void {
    if (!this.campaignActText) return;
    const wave = this.state.waveNumber;
    const actIdx = Math.min(ACTS.length, Math.ceil(wave / WAVES_PER_ACT)) - 1;
    const act = ACTS[actIdx];
    this.campaignActText.setText(`АКТ ${act.act}/${ACTS.length}`).setColor(act.color);
    this.campaignWaveText.setText(`ВОЛНА ${wave}/${WAVES_DATA.length}`);
    this.campaignPips.forEach(({ box, mark }, i) => {
      const w = actIdx * WAVES_PER_ACT + i + 1;
      const def = WAVES_DATA[w - 1];
      const done = w < wave;
      const here = w === wave;
      box.setFillStyle(done ? 0x3a5a40 : here ? 0xffd166 : def?.isBoss ? 0x7a1f2b : def?.isInspection ? 0x1f6f6b : 0x15121b);
      box.setStrokeStyle(2, here ? 0xffffff : 0x534764);
      box.setScale(here ? 1.25 : 1);
      mark.setText(done ? '✓' : def?.isBoss ? '★' : def?.isInspection ? '⚙' : '');
      mark.setColor(here ? '#1f1610' : done ? '#8fe39a' : '#f4ecd8');
    });
  }

  private openCampaignMap(): void {
    this.hideHints();
    if (!this.campaignMap) return;
    this.tooltip?.hide();
    this.campaignMap.open(this.state.waveNumber, this.state.missions);
  }


  private createForemanGuide(x: number, y: number): void {
    // Speech plate (the foreman portrait used to sit under it, fully covered)
    const bubble = this.add.image(x + 195, y, 'ui_speech_bubble');
    bubble.setScale(3);
    this.speechBubbleText = this.add.text(x + 195, y, `Потяните рычаг Кузницы${keyHint('Пробел')} или расставьте автоматонов!`, {
      fontFamily: 'monospace',
      fontSize: '16px',
      color: '#ffd166',
      align: 'center',
      wordWrap: { width: 440 }
    }).setOrigin(0.5);
    // the plate is ~80 px tall: long lines shrink instead of spilling out
    fitBox(this.speechBubbleText, 450, 74);
  }

  private createBenchArea(): void {
    // Reserve shelf under the slot machine: two rows of five slots
    const shelfX = 224 - this.margin;
    const shelfY = 888;
    // a header strip above the slots, so the «РЕЗЕРВ» title sits inside the panel, not on its edge
    const benchBg = this.add.rectangle(shelfX, shelfY - 8, 400, 212, 0x18141f);
    benchBg.setStrokeStyle(2, 0x3d3047);

    this.benchTitle = this.add.text(shelfX, shelfY - 98, '', {
      fontSize: '16px',
      color: '#ffd166',
      fontStyle: 'bold'
    }).setOrigin(0.5);
    fitBox(this.benchTitle, 380, 24);
    InfoTip.of(this).attach(
      this.benchTitle,
      'Резерв',
      `Сюда попадают призванные роботы. Мест: ${BALANCE.BENCH_CAP}.\nЕсли резерв полон, самый слабый робот переплавляется в шестерни (${BALANCE.BENCH_MELT_COGS} за 1★, вдвое больше за каждый уровень).`
    );

    this.benchSlots = [];
    const slotStartX = shelfX - 150;
    const slotSpacing = 75;
    for (let i = 0; i < BALANCE.BENCH_CAP; i++) {
      const slotX = slotStartX + (i % 5) * slotSpacing;
      const slotY = shelfY - 40 + Math.floor(i / 5) * 86;
      const slotOutline = this.add.rectangle(slotX, slotY, 68, 80, 0x241d2c);
      slotOutline.setStrokeStyle(1, 0x534764, 0.7);
      this.benchSlots.push({ x: slotX, y: slotY });
    }
    this.refreshBenchTitle();
  }

  private refreshBenchTitle(): void {
    this.benchTitle?.setText(`РЕЗЕРВ  ${this.state.reserveBench.length} / ${BALANCE.BENCH_CAP}`);
  }

  private createSlotControls(): void {
    // Slot Lever and Reel wiring
    this.reelView.on('spin_requested', () => this.handleSpinClick());
    this.reelView.on('nudge_reel', (col: number) => {
      this.nudgeReel(col, 1);
    });
    this.reelView.on('toggle_hold', (reelIndex: number) => {
      this.toggleHoldReel(reelIndex);
    });

    // Hidden fallback text for legacy test compatibility
    this.spinButton = this.add.rectangle(-1000, -1000, 10, 10, 0x000000);
    this.spinButtonText = this.add.text(-1000, -1000, '');
    this.nudgeButtonText = this.add.text(-1000, -1000, '');
  }

  private createBattleControls(): void {
    // Round Cast-Iron Skull Valve Button at bottom right of battle window
    // A big labelled «В БОЙ» button (the most important action after preparing) with the skull
    // emblem, and the speed button of the same width above it, at the field's bottom-right corner
    // inside the window's right edge, right of the grid (the window grows by fieldGrow per side)
    const bx = 1758 + this.fieldGrow;
    // gold, like «КРУТИТЬ»: the two main actions share one look
    this.engageButton = this.add.rectangle(bx, 922, 160, 80, 0xf0b44c);
    this.engageButton.setStrokeStyle(3, 0xffd166);
    this.engageButton.setInteractive({ useHandCursor: true });
    this.engageIcon = this.add.image(bx - 50, 922, 'ui_btn_round_skull').setScale(1.15);

    this.engageButtonText = this.add.text(bx + 20, 922, `В БОЙ ▶${keyHint('Enter')}`, {
      fontFamily: 'monospace',
      fontSize: '26px',
      color: '#2a1a0c',
      fontStyle: 'bold'
    }).setOrigin(0.5);
    fitBox(this.engageButtonText, 96, 58);

    this.skullBtnPulseTween = this.tweens.add({
      targets: this.engageButton,
      scaleX: 1.04,
      scaleY: 1.04,
      duration: 750,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.easeInOut'
    });

    this.engageButton.on('pointerdown', () => this.handleEngageClick());

    // Game Speed Button
    this.speedButton = this.add.rectangle(bx, 844, 160, 48, 0x241d2c);
    this.speedButton.setStrokeStyle(2, 0x8c5836);
    this.speedButton.setInteractive({ useHandCursor: true });

    this.speedButtonText = this.add.text(bx, 844, 'СКОРОСТЬ: 1×', {
      fontFamily: 'monospace',
      fontSize: '18px',
      color: '#ffd166',
      fontStyle: 'bold'
    }).setOrigin(0.5);
    fitBox(this.speedButtonText, 148, 42);

    this.speedButton.on('pointerdown', () => {
      if (this.speedMultiplier === 1) this.speedMultiplier = 2;
      else if (this.speedMultiplier === 2) this.speedMultiplier = 4;
      else this.speedMultiplier = 1;
      this.speedButtonText.setText(`СКОРОСТЬ: ${this.speedMultiplier}×`);
    });

    this.waveInfoText = this.add.text(-1000, -1000, '');
  }

  private createSpecialWaveOverlays(): void {
    // Boss Bar at top center
    this.bossBarContainer = this.add.container(960, 85);

    const bossBarBg = this.add.rectangle(0, 0, 640, 26, 0x221010);
    bossBarBg.setStrokeStyle(2, 0xe63946);
    this.bossBarContainer.add(bossBarBg);

    this.bossBarFill = this.add.rectangle(-318, 0, 636, 22, 0xe63946);
    this.bossBarFill.setOrigin(0, 0.5);
    this.bossBarContainer.add(this.bossBarFill);

    this.bossBarText = this.add.text(0, 0, '★ ПАРОВОЙ БАРОН [ФАЗА 1: ДАВЛЕНИЕ] ★', {
      fontFamily: 'monospace',
      fontSize: '13px',
      color: '#ffffff',
      fontStyle: 'bold'
    }).setOrigin(0.5);
    this.bossBarContainer.add(this.bossBarText);

    this.bossBarContainer.setVisible(false);
    this.bossBarContainer.setDepth(200);

    // Inspection Banner
    this.inspectionBanner = this.add.container(960, 85);
    const inspectBg = this.add.rectangle(0, 0, 720, 32, 0x1f1610);
    inspectBg.setStrokeStyle(2, 0xffd166);
    this.inspectionBanner.add(inspectBg);

    this.inspectionText = this.add.text(0, 0, '', {
      fontFamily: 'monospace',
      fontSize: '14px',
      color: '#ffd166',
      fontStyle: 'bold'
    }).setOrigin(0.5);
    this.inspectionBanner.add(this.inspectionText);
    fitBox(this.inspectionText, 700, 30);

    this.inspectionBanner.setVisible(false);
    this.inspectionBanner.setDepth(200);
  }

  private createWaveResultOverlay(): void {
    this.waveResultContainer = this.add.container(960, 540);

    const overlay = this.add.rectangle(0, 0, FULL_W, 1080, 0x000000, 0.7);
    overlay.setInteractive();
    this.waveResultContainer.add(overlay);

    const panel = this.add.rectangle(0, 0, 960, 390, 0x1f1610);
    panel.setStrokeStyle(4, 0xffd166);
    this.waveResultContainer.add(panel);

    const title = this.add.text(0, -142, '★ ВОЛНА ОТРАЖЕНА! ★', {
      fontFamily: 'monospace',
      fontSize: '28px',
      color: '#ffd166',
      fontStyle: 'bold'
    }).setOrigin(0.5);
    this.waveResultContainer.add(title);

    this.waveResultText = this.add.text(0, -20, 'Награда за оборону: +25 Шестерней', {
      fontFamily: 'sans-serif',
      fontSize: '26px',
      align: 'center',
      wordWrap: { width: 876 },
      lineSpacing: 6,
      color: '#e9ecef'
    }).setOrigin(0.5);
    this.waveResultContainer.add(this.waveResultText);
    fitBox(this.waveResultText, 880, 175);

    const toShopBtn = this.add.rectangle(0, 121, 410, 76, 0xd4a373);
    toShopBtn.setStrokeStyle(2, 0xffd166);
    toShopBtn.setInteractive({ useHandCursor: true });
    this.waveResultContainer.add(toShopBtn);

    const toShopTxt = this.add.text(0, 121, 'В МАСТЕРСКУЮ ГОРНА ▶', {
      fontFamily: 'monospace',
      fontSize: '24px',
      color: '#1f1610',
      fontStyle: 'bold'
    }).setOrigin(0.5);
    this.waveResultContainer.add(toShopTxt);

    toShopBtn.on('pointerdown', () => {
      this.waveResultContainer.setVisible(false);
      this.openShop();
    });

    this.waveResultContainer.setVisible(false);
    this.waveResultContainer.setDepth(9000);
  }

  private wireEvents(): void {
    // Valve usage
    this.hud.on('use_valve', (choice: 'slow' | 'heal') => {
      if (this.state.phase === 'BATTLE') {
        SoundManager.getInstance().playValveHiss();
        RunReducer.dispatch(this.state, { type: 'USE_VALVE', choice }, this.rng, this.eventBus);
        this.refreshHUD();
      }
    });

    // Evolution selection
    this.evolutionModal.on('evolution_selected', (data: { unitId: string; chosenBranchDefId: string }) => {
      RunReducer.dispatch(this.state, { type: 'CHOOSE_EVOLUTION', unitId: data.unitId, chosenBranchDefId: data.chosenBranchDefId }, this.rng, this.eventBus);
      this.syncUnitCards();
      this.saveRun();
    });

    // Shop actions
    this.shopView.on('buy_symbol', (reelIndex: number, symbol: any) => {
      RunReducer.dispatch(this.state, { type: 'BUY_SYMBOL', reelIndex, symbol }, this.rng, this.eventBus);
      this.reelView.setGrid(ReelManager.extractGrid(this.state.reelStrips, this.state.reelIndices));
      this.refreshHUD();
      this.openShop();
    });

    this.shopView.on('gild_symbol', (reelIndex: number, symbolIndex: number) => {
      RunReducer.dispatch(this.state, { type: 'GILD_SYMBOL', reelIndex, symbolIndex }, this.rng, this.eventBus);
      this.reelView.setGrid(ReelManager.extractGrid(this.state.reelStrips, this.state.reelIndices));
      this.refreshHUD();
      this.openShop();
    });

    this.shopView.on('remove_symbol', (reelIndex: number, symbolIndex: number) => {
      RunReducer.dispatch(this.state, { type: 'REMOVE_SYMBOL', reelIndex, symbolIndex }, this.rng, this.eventBus);
      this.reelView.setGrid(ReelManager.extractGrid(this.state.reelStrips, this.state.reelIndices));
      this.refreshHUD();
      this.openShop();
    });

    this.shopView.on('buy_gadget', (gadgetId: string) => {
      RunReducer.dispatch(this.state, { type: 'BUY_GADGET', gadgetId }, this.rng, this.eventBus);
      this.refreshHUD();
      this.openShop();
    });

    this.shopView.on('reroll_shop', () => {
      RunReducer.dispatch(this.state, { type: 'REROLL_SHOP' }, this.rng, this.eventBus);
      this.refreshHUD();
      this.openShop();
    });

    this.shopView.on('close_shop', () => {
      this.shopView.hideShop();
      RunReducer.dispatch(this.state, { type: 'START_NEXT_WAVE' }, this.rng, this.eventBus);
      this.startPrepPhase();
    });

    // Evolution ready event from core
    this.eventBus.on('evolution_ready', (data) => {
      this.hideHints();
      const evoUnit = [...this.state.reserveBench, ...this.state.deployedUnits].find((u) => u.instanceId === data.unitInstanceId);
      this.evolutionModal.showEvolution(data.unitInstanceId, data.branchA, data.branchB, evoUnit?.starRank);
    });

    // Engine Core draft ready event
    this.eventBus.on('core_draft_ready', (data) => {
      this.hideHints();
      this.coreDraftModal.showDraft(data.choices);
    });

    this.coreDraftModal.on('core_selected', (coreId: string) => {
      RunReducer.dispatch(this.state, { type: 'EQUIP_CORE', coreId }, this.rng, this.eventBus);
      this.refreshHUD();
    });

    // Full bench: the weakest robot was melted down
    this.eventBus.on('wave_completed', (data) => {
      this.lastWaveReward = data.rewardCogs;
    });
    this.eventBus.on('inspection_completed', data => {
      this.inspectionResult = data.success ? t('inspection.success', { cogs: data.bonusCogs }) :
        t('inspection.fail', { hp: (this.state.combatState?.boilerHp ?? this.state.boilerHp) - this.state.boilerHp });
    });

    this.eventBus.on('bench_overflow', (data) => {
      const name = t(UNITS_DATA[data.unitDefId]?.nameKey ?? '') || 'Робот';
      this.showFloatingText(224 - this.margin, 760, `Резерв полон: ${name} → +${data.cogs} шест.`, '#ffd166');
    });

    // Smelt text floater & fusion vortex
    this.eventBus.on('unit_smelted', (data) => {
      SoundManager.getInstance().playSmelt();
      const card = this.unitCards.get(data.targetId);
      if (card) {
        AnimationFX.playSmeltVortex(this, card.x, card.y);
        this.spawnParticleBurst(card.x, card.y, 'fx_spark_particle', 16);
        card.refreshLevel();
      }
    });
  }

  /** Portable Turret: a see-through copy of a robot that fights for one battle. */
  private spawnTurretCards(): void {
    const combat = this.state.combatState;
    if (!combat) return;
    for (const u of combat.units) {
      if (!u.isTurret || this.unitCards.has(u.id)) continue;
      const pos = this.gridView.getSlotWorldPos(u.col, u.row);
      const copy = { ...u.sourceUnit, instanceId: u.id, deployedSlot: { col: u.col, row: u.row } };
      const card = new UnitCard(this, pos.x, pos.y, copy, this.tooltip);
      card.setDeployedMode(true);
      card.setDraggableEnabled(false);
      card.setAlpha(0.75);
      this.unitCards.set(u.id, card);
      this.showFloatingText(pos.x, pos.y - 60, 'Турель!', '#5ae0d0');
    }
  }

  public deployUnit(unitId: string, col: number, row: number): void {
    RunReducer.dispatch(this.state, { type: 'DEPLOY_UNIT', unitId, col, row }, this.rng, this.eventBus);
    this.syncUnitCards();
    this.refreshHUD();
  }

  public handleSpinClick(): void {
    if (this.isSpinning || this.state.phase !== 'PREP' || this.fieldBlocked()) return;

    // Check if extra spin and can't afford steam
    if (this.state.freeSpinsLeft <= 0 && this.state.economy.steam < BALANCE.EXTRA_SPIN_STEAM_COST) {
      this.showFloatingText(240 - this.margin, 500, 'Недостаточно Пара!', '#e63946');
      return;
    }

    this.isSpinning = true;
    this.spinButtonText?.setText('ВРАЩЕНИЕ...');
    this.spinButton?.setFillStyle(0x6c757d);
    this.reelView.setSpinEnabled(false);

    // The reducer resets holds after rolling. Animate the reels that actually turned.
    const held: [boolean, boolean, boolean] = [...this.state.heldReels];
    RunReducer.dispatch(this.state, { type: 'SPIN' }, this.rng, this.eventBus);
    if (!this.state.lastSpinResult) {
      this.isSpinning = false;
      this.reelView.clearPaylines();
      this.reelView.updateHolds(this.state.heldReels);
      this.refreshHUD();
      this.showFloatingText(224 - this.margin, 434, t('ui.jam_stopped'), '#ff8a7a');
      return;
    }
    const finalGrid = ReelManager.extractGrid(this.state.reelStrips, this.state.reelIndices);

    this.reelView.playSpinAnimation(finalGrid, held, () => {
      this.isSpinning = false;
      this.reelView.updateHolds(this.state.heldReels);
      this.refreshHUD();
      // three crowns: choose the legendary once the reels have stopped
      this.offerJackpotChoice();

      if (this.state.lastSpinResult) {
        this.reelView.highlightWinningLines(this.state.lastSpinResult);
        if (this.state.lastSpinResult.lineHits && this.state.lastSpinResult.lineHits.length > 0) {
          if (this.speechBubbleText) {
            this.speechBubbleText.setText('Отлично! Сплав готов! Автоматон призван в резерв!');
          }
        }
      }

      this.syncUnitCards();
    });
  }

  public handleEngageClick(): void {
    if (this.isSpinning || this.state.phase !== 'PREP' || this.fieldBlocked()) return;

    if (this.state.deployedUnits.length === 0) {
      // Quality-of-life: if player clicks Engage with units on bench, auto-deploy them to frontline
      if (this.state.reserveBench.length > 0 && this.state.deployedUnits.length === 0) {
        // nothing on the field yet: line the bench up in the first free cells, up to the limit
        const taken = new Set(this.state.deployedUnits.map((u) => `${u.deployedSlot?.col},${u.deployedSlot?.row}`));
        const free: [number, number][] = [];
        for (let c = 0; c < 2; c++) for (let r = 0; r < BALANCE.GRID_ROWS; r++) if (!taken.has(`${c},${r}`)) free.push([c, r]);
        const room = SkillManager.unitCap(this.state) - this.state.deployedUnits.length;
        const toDeploy = [...this.state.reserveBench].slice(0, Math.max(0, room));
        toDeploy.forEach((u, i) => {
          if (free[i]) this.deployUnit(u.instanceId, free[i][0], free[i][1]);
        });
      } else {
        this.showFloatingText(960, 300, `Сначала покрутите барабаны${keyHint('Пробел')} и призовите автоматонов!`, '#ffd166');
        return;
      }
    }

    // Switch to Battle Phase
    this.saveRun();
    this.inspectionResult = '';
    RunReducer.dispatch(this.state, { type: 'START_BATTLE' }, this.rng, this.eventBus);
    this.scoutBanner?.setVisible(false);
    this.reelView.clearPaylines();
    this.gridView.setBattleMode(true);
    if (this.skullBtnPulseTween) this.skullBtnPulseTween.pause();
    this.engageButton.setAlpha(0.5).setScale(1);
    this.engageIcon.setAlpha(0.5);
    this.engageButtonText.setText('БОЙ...');
    if (this.speechBubbleText) {
      this.speechBubbleText.setText('Орда мародёров наступает! Защищайте Котёл!');
    }

    for (const card of this.unitCards.values()) {
      card.setDraggableEnabled(false);
    }
    this.spawnTurretCards();

    // Check boss or inspection
    if (this.state.waveNumber === 10) {
      this.bossBarText.setText('★ ПАРОВОЙ БАРОН [ФАЗА 1: ДАВЛЕНИЕ] ★');
      this.bossBarFill.setFillStyle(0xe63946);
      this.bossBarContainer.setVisible(true);
    } else if (this.state.waveNumber === 20) {
      this.bossBarText.setText('★ ИМПЕРАТРИЦА КОРРОЗИИ [ФАЗА 1: КИСЛОТА] ★');
      this.bossBarFill.setFillStyle(0x2ec4b6);
      this.bossBarContainer.setVisible(true);
    } else if (this.state.waveNumber === 30) {
      this.bossBarText.setText('★ ЖЕЛЕЗНЫЙ КОЛОСС [ФАЗА 1: ТИТАН] ★');
      this.bossBarFill.setFillStyle(0xffd166);
      this.bossBarContainer.setVisible(true);
    }
    const trial = WAVES_DATA[this.state.waveNumber - 1]?.inspectionChallenge;
    if (trial?.type === 'speed_trial') {
      this.inspectionText.setText(t('inspection.banner', { seconds: trial.targetParam, cogs: trial.bonusCogs }));
      this.inspectionBanner.setVisible(true);
    }

    this.refreshHUD();
  }

  public override update(_time: number, delta: number): void {
    if (this.state.phase === 'BATTLE' && this.state.combatState) {
      this.combatAccumulator += (delta / 1000) * this.speedMultiplier;

      // Fixed timestep 0.05s
      while (this.combatAccumulator >= 0.05) {
        RunReducer.dispatch(this.state, { type: 'STEP_BATTLE', dt: 0.05 }, this.rng, this.eventBus);
        this.combatAccumulator -= 0.05;

        // Process visual events
        this.processCombatEvents();

        if (this.state.phase !== 'BATTLE') break;
      }

      this.syncCombatEntities();
      this.refreshHUD();

      // Check battle end
      const postCombatPhase = this.state.phase as string;
      if (postCombatPhase === 'RESULT') {
        this.handleWaveVictory();
      } else if (postCombatPhase === 'GAME_OVER') {
        this.handleGameOver(false);
      } else if (postCombatPhase === 'VICTORY') {
        this.handleGameOver(true);
      }
    }
  }

  private processCombatEvents(): void {
    if (!this.state.combatState) return;

    for (const ev of this.state.combatState.events) {
      if (ev.type === 'breach') {
        SoundManager.getInstance().playValveHiss();
        this.spawnParticleBurst(480, 300, 'fx_smoke_particle', 16);
        AnimationFX.playValveEruption(this);
        const damage = ev.amount ?? 1;
        this.showFloatingText(480, 300, damage ? t('ui.breach_damage', { damage }) : t('ui.breach_blocked'),
          damage ? '#e63946' : '#8fe39a');
      } else if (ev.type === 'boss_phase') {
        SoundManager.getInstance().playBossAlarm();
        this.spawnParticleBurst(960, 300, 'fx_fire_particle', 20);
        AnimationFX.spawnShockwaveRing(this, 960, 300, 0xff0054, 160);
        if (this.state.waveNumber === 10) {
          this.bossBarText.setText('★ ПАРОВОЙ БАРОН [ФАЗА 2: ПЕРЕГРЕВ] ★');
          this.bossBarFill.setFillStyle(0xff0054);
        } else if (this.state.waveNumber === 20) {
          this.bossBarText.setText('★ ИМПЕРАТРИЦА КОРРОЗИИ [ФАЗА 2: ВЫЛЕТ РОЯ] ★');
          this.bossBarFill.setFillStyle(0xb7094c);
        } else if (this.state.waveNumber === 30) {
          this.bossBarText.setText('★ ЖЕЛЕЗНЫЙ КОЛОСС [РЕАКТОР: ПЕРЕГРУЗКА] ★');
          this.bossBarFill.setFillStyle(0xffbe0b);
        }
        this.cameras.main.flash(400, 255, 60, 0);
      } else if (ev.type === 'death') {
        SoundManager.getInstance().playEnemyDeath();
        const vis = this.enemyVisuals.get(ev.sourceId);
        if (vis) {
          this.killEnemyVisual(ev.sourceId, vis);
        }
      } else if (ev.type === 'attack') {
        const card = ev.sourceId ? this.unitCards.get(ev.sourceId) : undefined;
        if (card) {
          SoundManager.getInstance().playAttack(card.unit.faction);
          const cu = this.state.combatState.units.find((u) => u.id === ev.sourceId);
          const isRanged = (cu?.attackRange ?? 1) > 1;
          const tv = ev.targetId ? this.enemyVisuals.get(ev.targetId) : undefined;
          const target = tv ? { x: tv.container.x, y: tv.container.y - tv.bodyH * 0.45 + 30 } : undefined;
          card.playAttack(isRanged, undefined, target);
        } else {
          SoundManager.getInstance().playAttack('cog');
          const enemyVis = ev.sourceId ? this.enemyVisuals.get(ev.sourceId) : undefined;
          if (enemyVis) {
            enemyVis.attackingUntil = this.time.now + 420;
            if (!playForgeAttack(enemyVis.sprite, enemyVis.key, 'walk')) {
              AnimationFX.playAttackAnimation(this, enemyVis.sprite, false);
            }
          }
        }
      } else if (ev.type === 'heal' || ev.type === 'revive') {
        const card = ev.targetId ? this.unitCards.get(ev.targetId) : undefined;
        if (card && (ev.amount ?? 0) > 0) {
          const text = ev.type === 'revive' ? 'ВОССТАЛ!' : `+${ev.amount}`;
          this.showFloatingText(card.x + Phaser.Math.Between(-8, 8), card.y - 40, text, '#7dffa8');
        }
      } else if (ev.type === 'damage') {
        const enemyVis = ev.targetId ? this.enemyVisuals.get(ev.targetId) : undefined;
        const card = ev.targetId ? this.unitCards.get(ev.targetId) : undefined;
        let pos: { x: number; y: number } | null = null;
        if (enemyVis) {
          pos = { x: enemyVis.container.x, y: enemyVis.container.y - enemyVis.bodyH * 0.55 };
          enemyVis.sprite.setTintFill(0xffffff);
          this.time.delayedCall(70, () => {
            if (enemyVis.sprite.active) enemyVis.sprite.clearTint();
          });
        } else if (card) {
          pos = { x: card.x, y: card.y - 30 };
          card.playHitFlash();
        } else if (ev.x !== undefined && ev.y !== undefined) {
          pos = this.gridView.getSlotWorldPos(Math.floor(ev.x), ev.y);
        }
        if (pos) {
          if (this.textures.exists('tex_slash_arc') && enemyVis) {
            const slash = this.add.image(pos.x, pos.y, 'tex_slash_arc').setDepth(1900).setScale(1.5);
            this.tweens.add({
              targets: slash,
              alpha: { from: 1, to: 0 },
              scale: { from: 1.5, to: 2.1 },
              duration: 160,
              onComplete: () => slash.destroy()
            });
          }
          this.spawnParticleBurst(pos.x, pos.y, 'fx_spark_particle', 4);
          this.showFloatingText(pos.x + Phaser.Math.Between(-10, 10), pos.y - 24, `-${ev.amount}`, enemyVis ? '#ffe066' : '#ff5a5a');
        }
      }
    }
  }

  /** Death: white flash, pop, debris; the sprite then falls apart and fades. */
  private killEnemyVisual(id: string, vis: EnemyVisual): void {
    this.enemyVisuals.delete(id);
    const { container, sprite } = vis;
    const cx = container.x;
    const cy = container.y - vis.bodyH * 0.45;
    sprite.anims.stop();
    sprite.setTintFill(0xffffff);
    if (this.textures.exists('tex_scrap_debris')) this.spawnParticleBurst(cx, cy, 'tex_scrap_debris', 7);
    this.spawnParticleBurst(cx, cy, 'fx_fire_particle', 6);
    this.spawnParticleBurst(cx, cy, 'fx_smoke_particle', 4);
    AnimationFX.spawnShockwaveRing(this, cx, container.y - 6, 0xffa500, 40);
    this.time.delayedCall(80, () => {
      if (sprite.active) sprite.setTint(0x6b5a7a);
    });
    this.tweens.add({
      targets: container,
      alpha: 0,
      angle: sprite.flipX ? 12 : -12,
      y: container.y + 6,
      duration: 380,
      delay: 90,
      ease: 'Quad.easeIn',
      onComplete: () => container.destroy()
    });
  }

  private syncCombatEntities(): void {
    if (!this.state.combatState) return;

    // 0. Robots knocked out this battle fall and lie there until the wave ends
    const standing = new Set(this.state.combatState.units.filter((u) => !u.isDead).map((u) => u.id));
    for (const u of this.state.deployedUnits) {
      const card = this.unitCards.get(u.instanceId);
      if (card && !standing.has(u.instanceId)) card.setFallen(true);
      else if (card?.fallen) card.setFallen(false); // brought back by a Phoenix Mech
    }

    // 1. Sync defender unit HP
    for (const u of this.state.combatState.units) {
      const card = this.unitCards.get(u.id);
      if (card) {
        card.updateHealth(u.hp, u.maxHp);
        // robots walk to enemies out of their reach
        card.followCombatPosition(
          this.gridView.x + u.x * this.gridView.tileWidth,
          this.gridView.y + u.y * this.gridView.tileHeight
        );
      }
    }

    // 2. Sync enemy sprites
    const currentEnemyIds = new Set(this.state.combatState.enemies.filter((e) => !e.isDead).map((e) => e.id));

    // Remove enemies that vanished without a death event (breach, wave end)
    for (const [id, visual] of this.enemyVisuals.entries()) {
      if (!currentEnemyIds.has(id)) {
        this.killEnemyVisual(id, visual);
      }
    }

    for (const enemy of this.state.combatState.enemies) {
      if (enemy.isDead) continue;

      let visual = this.enemyVisuals.get(enemy.id);
      if (!visual) {
        visual = this.createEnemyVisual(enemy.id, enemy.def.spriteKey, enemy.isBoss);
        this.enemyVisuals.set(enemy.id, visual);
      }

      const colX = this.gridView.x + enemy.x * this.gridView.tileWidth + this.gridView.tileWidth / 2 + visual.enter;
      const footY = this.gridView.y + enemy.row * this.gridView.tileHeight + this.gridView.tileHeight / 2 + FOOT_DY;
      const moving = Math.abs(enemy.x - visual.lastX) > 0.0005;
      visual.lastX = enemy.x;
      visual.container.setPosition(Math.round(colX), footY);
      visual.container.setDepth(Math.floor(footY));

      if (this.time.now > visual.attackingUntil) {
        playLoop(visual.sprite, visual.key, moving ? 'walk' : 'idle');
      }

      const hpPct = Math.max(0, enemy.hp / enemy.maxHp);
      visual.hpBarFill.setSize(visual.hpW * hpPct, 4);

      if (enemy.isBoss) {
        this.bossBarFill.setSize(636 * hpPct, 22);
      }
    }
  }

  private createEnemyVisual(id: string, key: string, isBoss: boolean): EnemyVisual {
    const def = SpriteForge.get(key);
    const size = def?.size ?? 32;
    const flying = def?.flying ?? false;
    const scale = fieldScale(size);
    const b = SpriteForge.bounds(key);
    const bodyW = b ? (b.right - b.left + 1) * scale : size * scale;
    const bodyH = b ? (size - b.top) * scale : size * scale;

    const container = this.add.container(0, 0);
    const shadow = this.add.ellipse(0, -2, Math.max(40, bodyW * 0.7), flying ? 10 : 16, 0x0b1408, flying ? 0.22 : 0.38);
    container.add(shadow);

    const sprite = this.add.sprite(0, scale, key).setOrigin(0.5, 1).setScale(scale).setFlipX(true);
    if (this.anims.exists(`${key}_walk`)) sprite.play({ key: `${key}_walk`, startFrame: Phaser.Math.Between(0, 3) });
    container.add(sprite);
    if (flying) {
      this.tweens.add({
        targets: sprite,
        y: scale - 8,
        duration: 600 + Phaser.Math.Between(0, 200),
        yoyo: true,
        repeat: -1,
        ease: 'Sine.easeInOut'
      });
    }

    const hpW = isBoss ? 0 : Phaser.Math.Clamp(Math.round(bodyW * 0.55), 36, 72);
    const barY = -bodyH - (flying ? 16 : 8);
    const hpBarBg = this.add.rectangle(0, barY, hpW + 4, 8, 0x17121f);
    const hpBarFill = this.add.rectangle(-hpW / 2, barY, hpW, 4, 0xe63946).setOrigin(0, 0.5);
    hpBarBg.setVisible(!isBoss);
    hpBarFill.setVisible(!isBoss);
    container.add(hpBarBg);
    container.add(hpBarFill);

    // evolved enemies wear their mutation badges above the health bar
    const evolved = this.state.combatState?.enemies.find((e) => e.id === id)?.mutations ?? [];
    if (evolved.length > 0) {
      const badges = evolved.map((m) => MUTATIONS_DATA[m.id].badge).join('');
      container.add(
        this.add.text(0, barY - 14, badges, { fontSize: '16px', color: '#ff8a7a', fontStyle: 'bold', stroke: '#1f1610', strokeThickness: 3 }).setOrigin(0.5)
      );
    }

    // spawn pop-in
    container.setAlpha(0);
    this.tweens.add({ targets: container, alpha: 1, duration: 220 });

    const enemyDef = Object.values(ENEMIES_DATA).find((e) => e.spriteKey === key);
    if (enemyDef) {
      InfoTip.of(this).attach(sprite, t(enemyDef.nameKey), () => {
        const live = this.state.combatState?.enemies.find((e) => e.id === id);
        const hp = live ? `${Math.max(0, Math.ceil(live.hp))}/${live.maxHp}` : `${enemyDef.hp}`;
        const dmg = live ? live.damage : enemyDef.damage;
        const muts = (live?.mutations ?? [])
          .map((m) => `${MUTATIONS_DATA[m.id].badge} ${t(MUTATIONS_DATA[m.id].nameKey)} ${'I'.repeat(m.tier)}`)
          .join(', ');
        const shield = live && live.shield > 0 ? ` · Щит: ${Math.ceil(live.shield)}` : '';
        return `${t(enemyDef.descKey)}\nЗдоровье: ${hp}${shield} · Урон: ${dmg} · Броня: ${enemyDef.armor}${muts ? `\nМутации: ${muts}` : ''}`;
      });
    }
    const visual: EnemyVisual = { container, sprite, hpBarFill, hpW, key, flying, lastX: -1, attackingUntil: 0, bodyH, enter: 0 };
    // on a wide battlefield the spawn point is far from the edge: walk in from it
    if (this.margin > 0) {
      visual.enter = this.margin + 40;
      this.tweens.add({ targets: visual, enter: 0, duration: 700, ease: 'Sine.easeOut' });
    }
    return visual;
  }

  private handleWaveVictory(): void {
    this.syncUnitCards(); // drops the one-battle turret copies
    this.bossBarContainer.setVisible(false);
    this.inspectionBanner.setVisible(false);
    this.gridView.setBattleMode(false);

    if (this.skullBtnPulseTween) this.skullBtnPulseTween.resume();
    this.engageButton.setAlpha(1);
    this.engageIcon.setAlpha(1);
    this.engageButtonText.setText(`В БОЙ ▶${keyHint('Enter')}`);
    if (this.speechBubbleText) {
      this.speechBubbleText.setText('Волна успешно отражена! Получена награда шестернями!');
    }
    ParticleKit.coinShower(this, 60);

    // Clear enemy visuals
    for (const visual of this.enemyVisuals.values()) {
      visual.container.destroy();
    }
    this.enemyVisuals.clear();

    // robots can be rearranged right after the wave
    this.syncUnitCards();

    const result = [`Награда за волну: +${this.lastWaveReward} шестерён`];
    if (this.inspectionResult) result.push(this.inspectionResult);
    const order = this.state.missions?.[this.state.waveNumber];
    const mission = missionAt(this.state.waveNumber);
    if (mission && order) {
      result.push(t(`mission.${order.route}.${order.success ? 'win' : 'fail'}`));
      result.push(order.success ? t('mission.aid', { boss: mission.boss }) + ' · ' + supportText(order.route) : t('mission.lost'));
    }
    this.waveResultText.setText(result.join('\n'));
    this.waveResultContainer.setVisible(true);

    if (this.state.waveNumber % 10 === 0) {
      this.onBossDefeated(this.state.actNumber);
    }
  }

  public openShop(): void {
    this.hideHints();
    if (this.state.phase === 'RESULT') {
      RunReducer.dispatch(this.state, { type: 'ADVANCE_TO_SHOP' }, this.rng, this.eventBus);
    }
    const st = this.state;
    const discount = GadgetManager.discount(st);
    const stock = st.consumables;
    const pending: string[] = [];
    if (stock.gaskets > 0) pending.push(`Запасная прокладка ×${stock.gaskets}`);
    if (stock.spinsNextWave > 0) pending.push(`Прокрутки в следующей волне: +${stock.spinsNextWave}`);
    if (stock.overcharges > 0) pending.push(`Инжектор нитро ×${stock.overcharges}`);
    if (stock.turrets > 0) pending.push(`Портативная турель ×${stock.turrets}`);
    if (stock.grenades > 0) pending.push(`Шоковая мина ×${stock.grenades}`);
    this.shopView.showShop({
      cogs: st.economy.cogs,
      offers: st.shopOffers
        .map((id) => GADGETS_DATA[id])
        .filter(Boolean)
        .map((def) => ({ def, price: GadgetManager.price(st, def.id) })),
      prices: {
        symbol: EconomyManager.getAddSymbolCost(discount),
        gild: CoreEffects.gildCost(st),
        remove: EconomyManager.getRemoveSymbolCost(st.economy, discount),
        reroll: EconomyManager.getRerollCost(st.economy, discount)
      },
      owned: st.activeGadgets.map((id) => GADGETS_DATA[id]).filter(Boolean).map((g) => t(g.nameKey)),
      pending,
      strips: st.reelStrips,
      minStrip: BALANCE.MIN_STRIP_LENGTH,
      maxStrip: BALANCE.MAX_STRIP_LENGTH
    });
  }

  private startPrepPhase(): void {
    this.reelView.updateHolds(this.state.heldReels);
    this.engageButton.setAlpha(1);
    this.engageIcon.setAlpha(1);
    this.engageButtonText.setText(`В БОЙ ▶${keyHint('Enter')}`);

    const currentWave = this.state.waveNumber;
    const act = this.state.actNumber;
    const bgKey = ensureBackdrop(this.textures, act, this.fieldGrow / BG_SCALE, this.fieldTileW);
    if (this.battleBg && this.battleBg.texture.key !== bgKey) {
      this.showBackdrop(act);
      this.cameras.main.flash(500, 255, 240, 200);
    }
    this.waveInfoText.setText(`Волна ${currentWave} / 30 [АКТ ${act}]\nПодготовьте позиции и крутите горн-слот!`);

    // Chapter transitions and boss speeches
    this.refreshStoryPlate();
    const chapter = chapterForWave(currentWave);
    if (currentWave === 11 || currentWave === 21) {
      this.showFloatingText(960, 400, `★ ${chapter.title.toUpperCase()} ★`, currentWave === 11 ? '#2ec4b6' : '#ffbe0b');
      SoundManager.getInstance().playBossAlarm();
      this.playStory(chapter.intro);
    } else if (currentWave % 10 === 0) {
      this.playStory(chapter.bossTaunt);
    }

    this.refreshHUD();
    this.syncUnitCards();
    this.offerMission();
    this.saveRun();
  }

  private handleGameOver(victory: boolean): void {
    // the run is over: nothing to continue
    RunSave.clear();
    const go = (): void => {
      this.scene.start('GameOverScene', {
        victory,
        wave: this.state.waveNumber,
        boilerHp: this.state.boilerHp,
        cogs: this.state.economy.cogs,
        seed: Number(this.state.seed),
        threat: this.state.threat,
        partsThisRun: [...this.partsThisRun]
      });
    };
    if (victory) this.onBossDefeated(3, go);
    else go();
  }

  private syncUnitCards(): void {
    const allUnits = [...this.state.reserveBench, ...this.state.deployedUnits];
    // outside battle nobody lies on the field: the fallen stand up for the next wave
    if (this.state.phase !== 'BATTLE') for (const card of this.unitCards.values()) card.setFallen(false);
    const activeIds = new Set(allUnits.map((u) => u.instanceId));

    // Destroy cards for removed/smelted units (and evolved ones, which need their new sprite)
    const defById = new Map(allUnits.map((u) => [u.instanceId, u.defId]));
    for (const [id, card] of this.unitCards.entries()) {
      if (!activeIds.has(id) || defById.get(id) !== card.builtDefId) {
        card.destroy();
        this.unitCards.delete(id);
      }
    }

    // 1. Place Deployed Cards
    for (const unit of this.state.deployedUnits) {
      if (!unit.deployedSlot) continue;
      let card = this.unitCards.get(unit.instanceId);
      const slotPos = this.gridView.getSlotWorldPos(unit.deployedSlot.col, unit.deployedSlot.row);

      if (!card) {
        card = new UnitCard(this, slotPos.x, slotPos.y, unit, this.tooltip);
        this.attachCardDragHandling(card);
        this.unitCards.set(unit.instanceId, card);
      } else {
        card.setPosition(slotPos.x, slotPos.y);
        card.unit = unit;
        card.refreshLevel();
      }
      card.setDeployedMode(true);
    }

    // 2. Place Bench Cards
    for (let i = 0; i < this.state.reserveBench.length; i++) {
      const unit = this.state.reserveBench[i];
      const slot = this.benchSlots[i] ?? this.benchSlots[this.benchSlots.length - 1];
      let card = this.unitCards.get(unit.instanceId);

      if (!card) {
        card = new UnitCard(this, slot.x, slot.y, unit, this.tooltip);
        this.attachCardDragHandling(card);
        this.unitCards.set(unit.instanceId, card);
      } else {
        card.setPosition(slot.x, slot.y);
        card.unit = unit;
        card.refreshLevel();
      }
      card.setDeployedMode(false);
    }

    this.refreshBenchTitle();
    this.refreshMissionPlate();

    // robots that fought in the last wave were locked for the battle — unlock them for prep
    const canDrag = RunReducer.canArrange(this.state);
    for (const card of this.unitCards.values()) {
      card.setDraggableEnabled(canDrag);
    }
  }

  /** Campaign map (ribbon click / K) and the «МЕНЮ» button (Esc). */
  private setupCampaignAndMenu(): void {
    this.campaignMap = new CampaignMapModal(this);
    bindShortcut(this, 'keydown-K', () => {
      if (this.choosing() || this.skillTreeModal.visible) return;
      if (this.campaignMap.visible) this.campaignMap.hide();
      else this.openCampaignMap();
    });
    this.hud.on('open_menu', () => this.exitToMenu());
    bindShortcut(this, 'keydown-ESC', () => {
      // the Esc that skipped a story dialogue must not also leave for the menu
      if (DialogueModal.isBusy()) return;
      if (this.campaignMap.visible) this.campaignMap.hide();
      else if (this.skillTreeModal?.visible) this.skillTreeModal.hide();
      else this.exitToMenu();
    });
    // back from the menu: the run goes on exactly where it was
    const onWake = (): void => {
      this.cameras.main.fadeIn(250, 20, 16, 12);
      this.refreshHUD();
    };
    this.events.on(Phaser.Scenes.Events.WAKE, onWake);
    // scene events outlive a restart (new run): don't stack the handler
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => this.events.off(Phaser.Scenes.Events.WAKE, onWake));
  }

  /**
   * Leaves for the main menu without losing the run: the scene is put to sleep
   * (a battle freezes mid-fight) and the menu offers «Продолжить забег».
   */
  private exitToMenu(): void {
    if (this.state.phase === 'GAME_OVER' || this.state.phase === 'VICTORY') return;
    SoundManager.getInstance().playButtonClick();
    this.tooltip?.hide();
    this.campaignMap.hide();
    this.saveRun();
    this.scene.sleep();
    this.scene.run('MenuScene');
  }

  /** Skill tree window + its HUD button and hotkey. */
  private setupSkillTree(): void {
    this.skillTreeModal = new SkillTreeModal(this);
    const open = (): void => {
      if (this.state.phase === 'GAME_OVER' || this.state.phase === 'VICTORY') return;
      this.hideHints();
      this.skillTreeModal.open(this.state, RunReducer.canArrange(this.state));
    };
    this.hud.on('open_skills', open);
    bindShortcut(this, 'keydown-T', () => {
      if (this.choosing() || this.campaignMap.visible) return;
      if (this.skillTreeModal.visible) this.skillTreeModal.hide();
      else open();
    });
    this.skillTreeModal.on('buy_skill', (skillId: string) => {
      const before = SkillManager.rank(this.state, skillId);
      RunReducer.dispatch(this.state, { type: 'BUY_SKILL', skillId }, this.rng, this.eventBus);
      if (SkillManager.rank(this.state, skillId) > before) {
        SoundManager.getInstance().playSmelt();
        this.reelView.updateHolds(this.state.heldReels);
      }
      this.refreshHUD();
      this.skillTreeModal.refresh(this.state, RunReducer.canArrange(this.state));
    });
  }

  /** "What is this?" hints for everything that can be hovered. */
  private setupInfoTips(): void {
    const tip = InfoTip.of(this);
    this.hud.attachTips(tip);
    this.reelView.attachTips(tip, () => ({ holds: this.state.holdsLeft, nudges: this.state.nudgesLeft }));
    tip.attach(this.engageButton, 'В бой', 'Начинает волну (Enter). Во время боя роботов переставлять нельзя.');
    tip.attach(this.speedButton, 'Скорость боя', 'Переключает скорость сражения: 1×, 2×, 4×.');
    tip.zone(224 - this.margin, 806, 380, 30, 'Резерв роботов', 'Сюда попадают призванные роботы. Перетащите робота на любую клетку поля. Робота на робота той же линейки и уровня — слияние.');
  }

  /** Merge two units (same line + same level -> level + 1) or explain why not. */
  private tryMerge(targetId: string, sacrificeId: string): void {
    const all = [...this.state.reserveBench, ...this.state.deployedUnits];
    const target = all.find((u) => u.instanceId === targetId);
    const sacrifice = all.find((u) => u.instanceId === sacrificeId);
    if (!target || !sacrifice) return;
    const reason = SmeltManager.canMerge(target, sacrifice);
    const card = this.unitCards.get(targetId);
    const x = card?.x ?? 960;
    const y = (card?.y ?? 540) - 60;
    if (reason) {
      const msg: Record<string, string> = {
        different_archetype: 'Сливаются только роботы одной линейки!',
        different_level: `Нужен робот того же уровня (${target.starRank}★)`,
        max_level: 'Максимальный уровень — 5★',
        same_unit: ''
      };
      if (msg[reason]) this.showFloatingText(x, y, msg[reason], '#ffb08a');
      return;
    }
    RunReducer.dispatch(this.state, { type: 'SMELT_UNITS', targetId, sacrificeId }, this.rng, this.eventBus);
    this.showFloatingText(x, y, `СЛИЯНИЕ! Уровень ${target.starRank}★`, '#ffd166');
    ParticleKit.sparkleBurst(this, x, y + 40, 0xffd166, 14);
  }

  private attachCardDragHandling(card: UnitCard): void {
    card.on('card_dropped', (droppedCard: UnitCard) => {
      if (!RunReducer.canArrange(this.state)) {
        this.syncUnitCards();
        return;
      }

      const dropX = droppedCard.x;
      const dropY = droppedCard.y;

      // Check if dropped onto GridView
      const slot = this.gridView.getSlotAtWorldPos(dropX, dropY);
      if (slot) {
        // Check if there is already a unit in this slot
        const existingUnit = this.state.deployedUnits.find(
          (u) => u.deployedSlot?.col === slot.col && u.deployedSlot?.row === slot.row
        );

        if (
          existingUnit &&
          existingUnit.instanceId !== droppedCard.unit.instanceId &&
          SmeltManager.canMerge(existingUnit, droppedCard.unit) === null
        ) {
          // same line + same level: merge into the robot standing there
          this.tryMerge(existingUnit.instanceId, droppedCard.unit.instanceId);
        } else if (
          !existingUnit &&
          !droppedCard.unit.deployedSlot &&
          this.state.deployedUnits.length >= SkillManager.unitCap(this.state)
        ) {
          const cap = SkillManager.unitCap(this.state);
          this.showFloatingText(dropX, dropY - 50, `Лимит роботов на поле: ${cap}. Повышается в древе навыков${keyHint('T')}`, '#ffb08a');
        } else {
          // place / move (an occupied cell swaps the two robots)
          RunReducer.dispatch(
            this.state,
            { type: 'DEPLOY_UNIT', unitId: droppedCard.unit.instanceId, col: slot.col, row: slot.row },
            this.rng,
            this.eventBus
          );
        }
      } else if (dropY > 580) {
        // Dropped back onto Bench
        // Both rows share the same columns. Use the stationary slot, not the dragged card.
        const benchTarget = this.state.reserveBench.find((u, i) => {
          const slot = this.benchSlots[i];
          return slot && u.instanceId !== droppedCard.unit.instanceId &&
            Math.abs(dropX - slot.x) <= 34 && Math.abs(dropY - slot.y) <= 40;
        });

        if (benchTarget) {
          // SMELT on bench
          this.tryMerge(benchTarget.instanceId, droppedCard.unit.instanceId);
        } else if (droppedCard.unit.deployedSlot && this.state.reserveBench.length >= BALANCE.BENCH_CAP) {
          this.showFloatingText(224 - this.margin, 780, 'Скамейка полна', '#ff8a7a');
        } else if (droppedCard.unit.deployedSlot) {
          // UNDEPLOY
          RunReducer.dispatch(
            this.state,
            { type: 'UNDEPLOY_UNIT', unitId: droppedCard.unit.instanceId },
            this.rng,
            this.eventBus
          );
        }
      }

      this.syncUnitCards();
      this.refreshHUD();
    });
  }

  private refreshHUD(): void {
    this.hud.updateState({
      boilerHp: this.state.boilerHp,
      maxBoilerHp: this.state.maxBoilerHp,
      cogs: this.state.economy.cogs,
      steam: this.state.economy.steam,
      maxSteam: this.state.economy.maxSteam,
      heat: this.state.heat.currentHeat,
      wave: this.state.waveNumber,
      valveUsed: this.state.combatState?.valveUsed ?? false,
      battle: this.state.phase === 'BATTLE',
      activeCores: this.state.activeCores
    });

    this.hud.updateUnitsCount(this.state.deployedUnits.length, SkillManager.unitCap(this.state));

    if (this.reelView) {
      this.reelView.updateBadges(
        this.state.freeSpinsLeft,
        this.state.freeSpinsLeft > 0,
        BALANCE.EXTRA_SPIN_STEAM_COST
      );
      // spinning is for the preparation between waves
      this.reelView.setSpinEnabled(this.state.phase === 'PREP' && !this.isSpinning);
    }

    // Campaign ribbon: act and wave
    this.refreshCampaignRibbon();

    // Update Steampunk atmosphere & slot heat aura
    if (this.atmosphere) {
      this.atmosphere.updateHeatHaze(this.state.heat.currentHeat, 240, 310);
    }
    if (this.reelView) {
      this.reelView.updateHeatAura(this.state.heat.currentHeat);
    }

    // Spin button text
    if (this.state.phase === 'PREP') {
      if (this.state.freeSpinsLeft > 0) {
        this.spinButtonText?.setText(`КРУТИТЬ (${this.state.freeSpinsLeft} БЕСПЛ.)`);
        this.spinButton?.setFillStyle(0xd4a373);
      } else {
        this.spinButtonText?.setText(`КРУТИТЬ (ПАР: 1, +20 HEAT)`);
        this.spinButton?.setFillStyle(0xe76f51);
      }
      this.nudgeButtonText?.setText(`СДВИГ БАРАБАНА (${this.state.nudgesLeft})`);
    }
  }

  private showFloatingText(x: number, y: number, text: string, color: string): void {
    const floater = this.add.text(x, y, text, {
      fontFamily: 'monospace',
      fontSize: '15px',
      color,
      fontStyle: 'bold',
      stroke: '#000000',
      strokeThickness: 3
    }).setOrigin(0.5);

    floater.setDepth(1500);

    this.tweens.add({
      targets: floater,
      y: y - 40,
      alpha: 0,
      duration: 1000,
      ease: 'Cubic.easeOut',
      onComplete: () => floater.destroy()
    });
  }

  public spawnParticleBurst(x: number, y: number, textureKey: string, count = 8): void {
    for (let i = 0; i < count; i++) {
      const p = this.add.sprite(x, y, textureKey);
      p.setDepth(1200);
      const angle = Math.random() * Math.PI * 2;
      const speed = 40 + Math.random() * 90;
      const destX = x + Math.cos(angle) * speed;
      const destY = y + Math.sin(angle) * speed;
      this.tweens.add({
        targets: p,
        x: destX,
        y: destY,
        alpha: 0,
        scale: 0.2,
        duration: 350 + Math.random() * 250,
        ease: 'Cubic.easeOut',
        onComplete: () => p.destroy()
      });
    }
  }
}
