import type { RunState } from '../state/RunState';
import type { CombatSimulationState } from '../combat/combatEngine';
import { BALANCE } from '@data/balance';

// Each chapter has one radio call, one mission battle and one payoff at its boss.
export const MISSIONS = [
  { wave: 3, boss: 10, routes: ['tram', 'beacon'] },
  { wave: 13, boss: 20, routes: ['pumps', 'relay'] },
  { wave: 23, boss: 30, routes: ['breach', 'shelter'] }
] as const;
export type Mission = typeof MISSIONS[number];
export type Route = Mission['routes'][number];
export interface MissionRecord {
  route: Route;
  success?: boolean;
}

export function missionAt(wave: number): Mission | undefined {
  return MISSIONS.find(m => m.wave === wave);
}

export function chooseRoute(state: RunState, route: Route): void {
  const mission = missionAt(state.waveNumber);
  if (state.phase !== 'PREP' || !mission?.routes.some(r => r === route)) return;
  state.missions ??= {};
  state.missions[mission.wave] ??= { route };
}

// Check the actual starting positions, never a temporary turret or a robot's movement.
export function meetsObjective(state: RunState, route: Route): boolean {
  const slots = state.deployedUnits.flatMap(u => u.deployedSlot ? [u.deployedSlot] : []);
  const rows = new Set(slots.map(s => s.row));
  switch (route) {
    case 'tram': return rows.has(0) && rows.has(BALANCE.GRID_ROWS - 1);
    case 'beacon': return slots.filter(s => s.row === 2).length >= 2;
    case 'pumps': return (state.phase === 'PREP' || state.combatState?.valveUses === 0);
    case 'relay': return rows.size >= 4;
    case 'breach': return slots.filter(s => s.col >= 6).length >= 3;
    case 'shelter': return slots.filter(s => s.col < 2).length >= 3;
  }
}

export function finishMission(state: RunState): void {
  const record = state.missions?.[state.waveNumber];
  if (record && record.success === undefined) record.success = meetsObjective(state, record.route);
}

export function bossSupport(state: RunState): Route | undefined {
  const mission = MISSIONS.find(m => m.boss === state.waveNumber);
  const record = mission && state.missions?.[mission.wave];
  return record?.success ? record.route : undefined;
}

/** Only the boss battle's combat copies receive the reward. No persistent stat changes. */
export function applyBossSupport(state: RunState, combat: CombatSimulationState): void {
  const route = bossSupport(state);
  if (!route) return;
  if (route === 'pumps' && combat.gadgetMods) combat.gadgetMods.extraValves++;
  if (route === 'shelter' && combat.gadgetMods) combat.gadgetMods.freeLeaks++;
  for (const unit of combat.units) {
    if (unit.isTurret) continue;
    if (route === 'tram') unit.shield += Math.round(unit.maxHp * BALANCE.MISSION_SHIELD_PCT / 100);
    if (route === 'beacon') unit.damage = Math.round(unit.damage * (1 + BALANCE.MISSION_DAMAGE_PCT / 100));
    if (route === 'relay') {
      const speed = 1 + BALANCE.MISSION_SPEED_PCT / 100;
      unit.attackSpeed *= speed;
      unit.attackCooldown /= speed;
    }
    if (route === 'breach' && unit.col >= 4) {
      unit.damage = Math.round(unit.damage * (1 + BALANCE.MISSION_FRONT_PCT / 100));
    }
  }
}
