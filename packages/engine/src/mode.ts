import type {
  BulletSnapshot, EliminationRecord, GameEvent, GameOutcome, ModeId, PhysicsRules,
  PickupState, TankLoadout, TankSnapshot, WallRect, ZoneState,
} from '@ricochet/shared';
import type { ArenaMap } from './maze.js';
import { controlPointFfa } from './modes/control-point-ffa.js';

type Config = Record<string, unknown>;
export type HitEvent = Extract<GameEvent, { type: 'hit' }>;
export interface ModeContext<C extends object = Config> {
  map: ArenaMap;
  rules: Readonly<PhysicsRules>;
  config: Readonly<C>;
  tanks: TankSnapshot[];
}
export interface ModeState<S> { modeState: S; zones: ZoneState[]; pickups: PickupState[] }
export interface GameState<S = unknown, C extends object = Config> extends ModeState<S> {
  readonly mode: ModePlugin<S, C>;
  readonly modeConfig: Readonly<C>;
  readonly rules: Readonly<PhysicsRules>;
  readonly map: ArenaMap;
  readonly bins: readonly (readonly Readonly<WallRect>[])[];
  tanks: TankSnapshot[];
  bullets: BulletSnapshot[];
  tick: number;
  serial: number;
  /** Absolute tick at which residual projectiles finish settling. */
  settling: number | null;
  outcome: GameOutcome | null;
  events: GameEvent[];
  eliminations: EliminationRecord[];
}
export interface ModePlugin<S = unknown, C extends object = Config> {
  readonly id: ModeId;
  readonly name: string;
  readonly playerRange: Readonly<{ min: number; max: number }>;
  readonly defaultConfig: Readonly<C>;
  createState(ctx: ModeContext<C>): ModeState<S>;
  getLoadout(tank: TankSnapshot, game: GameState<S, C>): TankLoadout;
  cloneState(state: S): S;
  onBeforeStep?(game: GameState<S, C>): void;
  onAfterMove?(game: GameState<S, C>): void;
  /** Returning false consumes the projectile and prevents elimination. */
  onBulletHit?(game: GameState<S, C>, hit: HitEvent): boolean | void;
  onTankEliminated?(game: GameState<S, C>, elimination: EliminationRecord): void;
  onAfterStep?(game: GameState<S, C>): void;
  /** Takes ownership of victory/settling. Return null to continue the round. */
  evaluateOutcome?(game: GameState<S, C>): GameOutcome | null;
  /** Without a codec, modeState must be plain JSON data. */
  serializeModeState?(state: S): unknown;
  restoreModeState?(wire: unknown, ctx: ModeContext<C> & Pick<ModeState<S>, 'zones' | 'pickups'>): S;
  describeRules(config: Readonly<C>): Record<string, unknown>;
}

export class ModeRegistry {
  private readonly plugins = new Map<ModeId, ModePlugin>();
  register<S, C extends object>(plugin: ModePlugin<S, C>) {
    if (this.has(plugin.id)) throw new Error('Mode already registered: ' + plugin.id);
    // Only the registry erases the type pair. Every game dispatches to the same plugin that created its state.
    this.plugins.set(plugin.id, plugin as unknown as ModePlugin);
  }
  get(id: ModeId): ModePlugin {
    const plugin = this.plugins.get(id);
    if (!plugin) throw new Error('Unknown mode: ' + id);
    return plugin;
  }
  list(): ModePlugin[] { return [...this.plugins.values()]; }
  has(id: ModeId) { return this.plugins.has(id); }
}
const registry = new ModeRegistry();
registry.register(controlPointFfa);
export const registerMode = <S, C extends object>(plugin: ModePlugin<S, C>) => registry.register(plugin);
export const getMode = (id: ModeId) => registry.get(id);
export const listModes = () => registry.list();
export const hasMode = (id: ModeId) => registry.has(id);
