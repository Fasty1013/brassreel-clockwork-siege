import { describe, expect, it } from 'vitest';
import { bossSupport, meetsObjective, MISSIONS, type Route } from '@core/campaign/missions';
import { RunStateManager } from '@core/state/RunState';
import { RunReducer } from '@core/state/reducer';
import { PrngManager } from '@core/prng/prngManager';
import { UnitFactory } from '@core/units/unitFactory';
import { RunSave } from '@core/state/runSave';
import { setLocale, t } from '@data/i18n';

function fixture(wave: number, columns: number[], rows: number[]) {
  const state = RunStateManager.createInitialState('radio');
  const rng = PrngManager.createStreams(state.seed);
  state.waveNumber = wave;
  state.actNumber = Math.ceil(wave / 10);
  state.deployedUnits = columns.map((col, i) => {
    const robot = UnitFactory.createUnit('unit_cog_knight', rng.loot);
    robot.deployedSlot = { col, row: rows[i] };
    return robot;
  });
  return { state, rng };
}

describe('radio missions', () => {
  it('rejects late choices, other chapters and a second choice without consuming RNG', () => {
    const { state, rng } = fixture(3, [1], [1]);
    const before = PrngManager.serializeStreams(rng);
    RunReducer.dispatch(state, { type: 'CHOOSE_ROUTE', route: 'pumps' }, rng);
    expect(state.missions).toBeUndefined();
    RunReducer.dispatch(state, { type: 'CHOOSE_ROUTE', route: 'tram' }, rng);
    RunReducer.dispatch(state, { type: 'CHOOSE_ROUTE', route: 'beacon' }, rng);
    state.phase = 'SHOP';
    state.waveNumber = 13;
    RunReducer.dispatch(state, { type: 'CHOOSE_ROUTE', route: 'relay' }, rng);
    expect(state.missions).toEqual({ 3: { route: 'tram' } });
    expect(PrngManager.serializeStreams(rng)).toEqual(before);
  });

  it.each([
    ['tram', [4, 5], [0, 4]],
    ['beacon', [2, 5], [2, 2]],
    ['relay', [1, 2, 3, 4], [0, 1, 3, 4]],
    ['breach', [6, 7, 6], [1, 2, 3]],
    ['shelter', [0, 1, 0], [0, 1, 2]]
  ] as const)('%s uses the deployed formation, not the reserve', (route, cols, rows) => {
    const { state } = fixture(3, [...cols], [...rows]);
    expect(meetsObjective(state, route)).toBe(true);
    state.reserveBench.push(state.deployedUnits.pop()!);
    expect(meetsObjective(state, route)).toBe(false);
  });

  it('counts the first valve use even with a spare charge', () => {
    const { state, rng } = fixture(13, [2], [2]);
    state.activeGadgets.push('gadget_chrono_gear');
    RunReducer.dispatch(state, { type: 'START_BATTLE' }, rng);
    expect(meetsObjective(state, 'pumps')).toBe(true);
    RunReducer.dispatch(state, { type: 'USE_VALVE', choice: 'slow' }, rng);
    expect(state.combatState?.valveUsed).toBe(false);
    expect(meetsObjective(state, 'pumps')).toBe(false);
  });

  it('keeps a completed mission across a save and only helps on its own boss', () => {
    const { state, rng } = fixture(3, [4, 5], [0, 4]);
    state.boilerHp = state.maxBoilerHp = 50;
    RunReducer.dispatch(state, { type: 'CHOOSE_ROUTE', route: 'tram' }, rng);
    RunReducer.dispatch(state, { type: 'START_BATTLE' }, rng);
    for (let i = 0; i < 6000 && state.phase === 'BATTLE'; i++) {
      RunReducer.dispatch(state, { type: 'STEP_BATTLE', dt: 0.05 }, rng);
    }
    expect(state.phase).toBe('RESULT');
    expect(state.missions?.[3]?.success).toBe(true);
    RunReducer.dispatch(state, { type: 'START_NEXT_WAVE' }, rng);
    let raw = '';
    const store = { getItem: () => raw, setItem: (_: string, value: string) => { raw = value; }, removeItem: () => {} };
    expect(RunSave.save(state, rng, [], store)).toBe(true);
    const restored = RunSave.restore(RunSave.load(store)!).state;
    expect(bossSupport(restored)).toBeUndefined();
    restored.waveNumber = 10;
    expect(bossSupport(restored)).toBe('tram');
    restored.waveNumber = 20;
    expect(bossSupport(restored)).toBeUndefined();
  });

  it.each(MISSIONS.flatMap(m => m.routes.map(route => [route, m.wave, m.boss] as [Route, number, number])))(
    '%s only changes the relevant boss combat copies on success', (route, wave, boss) => {
      const battle = (success: boolean) => {
        const { state, rng } = fixture(boss, [3, 4], [0, 1]);
        state.missions = { [wave]: { route, success } };
        const before = JSON.stringify(state.deployedUnits);
        RunReducer.dispatch(state, { type: 'START_BATTLE' }, rng);
        expect(JSON.stringify(state.deployedUnits)).toBe(before);
        return state.combatState!;
      };
      const base = battle(false);
      const aided = battle(true);
      const unit = aided.units[0], original = base.units[0];
      switch (route) {
        case 'tram': expect(unit.shield).toBe(original.shield + Math.round(unit.maxHp * 0.2)); break;
        case 'beacon': expect(unit.damage).toBe(Math.round(original.damage * 1.1)); break;
        case 'pumps': expect(aided.gadgetMods!.extraValves).toBe(base.gadgetMods!.extraValves + 1); break;
        case 'relay': expect(unit.attackSpeed).toBeCloseTo(original.attackSpeed * 1.12); break;
        case 'breach':
          expect(unit.damage).toBe(original.damage);
          expect(aided.units[1].damage).toBe(Math.round(base.units[1].damage * 1.18));
          break;
        case 'shelter': expect(aided.gadgetMods!.freeLeaks).toBe(base.gadgetMods!.freeLeaks + 1); break;
      }
    });

  it('provides both locales for every radio call and outcome', () => {
    try {
      for (const locale of ['ru', 'en'] as const) {
        setLocale(locale);
        for (const mission of MISSIONS) {
          expect(t('mission.' + mission.wave)).not.toMatch(/^\[/);
          for (const route of mission.routes) {
            for (const field of ['name', 'goal', 'aid', 'win', 'fail', 'return']) {
              expect(t(`mission.${route}.${field}`)).not.toMatch(/^\[/);
            }
          }
        }
      }
    } finally { setLocale('ru'); }
  });
});
