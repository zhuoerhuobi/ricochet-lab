import { z } from 'zod';
import { ENGINE_VERSION } from './constants.js';

export type DeepReadonly<T> = T extends object
  ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
  : T;

export const EngineVersionSchema = z.literal(ENGINE_VERSION);
export const ModeIdSchema = z.string().min(1);
export type ModeId = z.infer<typeof ModeIdSchema>;
export const MazeStyleSchema = z.enum(['crossroads', 'courtyard', 'symmetric']);
export type MazeStyle = z.infer<typeof MazeStyleSchema>;
export const MetadataSchema = z.record(z.string(), z.unknown());
export const TickSchema = z.int().nonnegative();
export const SeedSchema = z.uint32();
const n = z.number();
const seat = z.int().nonnegative();
const nullableSeat = seat.nullable();
const meta = MetadataSchema.optional();
const position = { x: n, y: n };
const velocity = { vx: n, vy: n };

export const PhysicsRulesSchema = z.object({
  hz: z.int().positive(), decisionTicks: z.int().positive(), tickLimit: TickSchema,
  tankRadius: n, speed: n, reverseSpeed: n, turnSpeed: n, bulletRadius: n, bulletSpeed: n,
  cooldownTicks: TickSchema, maxShots: z.int().positive(), muzzleDistance: n,
  maxBounces: TickSchema.nullable(), bulletLifeTicks: TickSchema, selfHitGraceTicks: TickSchema, settleTicks: TickSchema,
});
export type PhysicsRules = z.infer<typeof PhysicsRulesSchema>;
export const TankLoadoutSchema = z.object({
  level: z.int().positive(), maxShots: z.int().positive(), shotsPerFire: z.int().positive(), volleySpread: n,
});
export type TankLoadout = z.infer<typeof TankLoadoutSchema>;
export const ActiveEffectSchema = z.object({
  id: z.string(), kind: z.string(), remainingTicks: TickSchema.nullable(), magnitude: n.optional(), meta,
});
export type ActiveEffect = z.infer<typeof ActiveEffectSchema>;
export const ZoneStateSchema = z.object({
  id: z.string(), kind: z.string(), level: z.int(), cell: z.int(), ...position, radius: n,
  occupant: nullableSeat, occupantTeam: nullableSeat, contested: z.boolean(), heldTicks: TickSchema, targetTicks: TickSchema, meta,
});
export type ZoneState = z.infer<typeof ZoneStateSchema>;
export const PickupStateSchema = z.object({
  id: z.string(), kind: z.string(), cell: z.int(), ...position, radius: n, ttlTicks: TickSchema.nullable(), meta,
});
export type PickupState = z.infer<typeof PickupStateSchema>;
export const WallRectSchema = z.object({ x1: n, y1: n, x2: n, y2: n, horizontal: z.boolean() });
export type WallRect = z.infer<typeof WallRectSchema>;
export const MazeMapSchema = z.object({
  seed: SeedSchema, style: MazeStyleSchema, cols: z.int().positive(), rows: z.int().positive(),
  cell: n, width: n, height: n, walls: z.array(WallRectSchema), links: z.array(z.array(z.int())), spawns: z.array(z.int()),
});
export type MazeMap = z.infer<typeof MazeMapSchema>;
export const TankStatsSchema = z.object({
  shots: TickSchema, bounces: TickSchema, selfHits: TickSchema, kills: TickSchema, upgrades: TickSchema, distance: n.nonnegative(),
});
export type TankStats = z.infer<typeof TankStatsSchema>;
export const TankSnapshotSchema = TankLoadoutSchema.extend({
  id: seat, team: nullableSeat, ...position, ...velocity, speed: n, angle: n, heading: z.int(),
  headingDelta: z.int(), cooldown: TickSchema, alive: z.boolean(), effects: z.array(ActiveEffectSchema), stats: TankStatsSchema,
});
export type TankSnapshot = z.infer<typeof TankSnapshotSchema>;
export const BulletSnapshotSchema = z.object({
  id: z.int(), owner: seat, team: nullableSeat, ...position, ...velocity, age: TickSchema, bounces: TickSchema, armed: z.boolean(),
});
export type BulletSnapshot = z.infer<typeof BulletSnapshotSchema>;
export const EliminationReasonSchema = z.enum(['direct', 'ricochet', 'self']);
export type EliminationReason = z.infer<typeof EliminationReasonSchema>;
export const OutcomeReasonSchema = z.enum(['direct', 'ricochet', 'self', 'mutual', 'timeout']);
export type OutcomeReason = z.infer<typeof OutcomeReasonSchema>;
const impact = { tick: TickSchema, target: seat, owner: seat, bulletId: z.int(), bounces: TickSchema, reason: EliminationReasonSchema, ...position };
export const EliminationRecordSchema = z.object(impact);
export type EliminationRecord = z.infer<typeof EliminationRecordSchema>;
export const GameOutcomeSchema = z.object({ winner: nullableSeat, winnerTeam: nullableSeat, reason: OutcomeReasonSchema, tick: TickSchema });
export type GameOutcome = z.infer<typeof GameOutcomeSchema>;
export const GameEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('fire'), tick: TickSchema, owner: seat, ...position, heading: z.int(), count: z.int().positive() }),
  z.object({ type: z.literal('bounce'), tick: TickSchema, bulletId: z.int(), owner: seat, ...position, nx: n, ny: n, bounces: TickSchema }),
  z.object({ type: z.literal('hit'), ...impact, ...velocity, tankX: n, tankY: n, heading: z.int() }),
  z.object({ type: z.literal('upgrade'), tick: TickSchema, target: seat, level: z.int(), ...position }),
  z.object({ type: z.literal('zone_change'), tick: TickSchema, zoneId: z.string(), level: z.int(), cell: z.int(), ...position }),
  z.object({ type: z.literal('pickup'), tick: TickSchema, target: seat, pickupId: z.string(), kind: z.string(), ...position }),
  z.object({ type: z.literal('effect'), tick: TickSchema, target: seat, kind: z.string(), action: z.enum(['applied', 'absorbed', 'expired']), ...position }),
]);
export type GameEvent = z.infer<typeof GameEventSchema>;
export const ActionInputSchema = z.object({ move: n.optional(), turn: n.optional(), fire: z.boolean().optional() });
export type ActionInput = z.infer<typeof ActionInputSchema>;
export const ViewRulesSchema = PhysicsRulesSchema.catchall(z.unknown());
export const ObservationV2Schema = z.object({
  version: EngineVersionSchema,
  // Modes with private state include its JSON representation for cross-runtime forward simulation.
  mode: z.object({ id: ModeIdSchema, name: z.string(), config: MetadataSchema, state: z.unknown().optional() }),
  tick: TickSchema, serial: TickSchema, rules: ViewRulesSchema, self: TankSnapshotSchema,
  enemy: TankSnapshotSchema.nullable(), enemies: z.array(TankSnapshotSchema), tanks: z.array(TankSnapshotSchema),
  zones: z.array(ZoneStateSchema), pickups: z.array(PickupStateSchema), bullets: z.array(BulletSnapshotSchema),
  map: MazeMapSchema, eliminations: z.array(EliminationRecordSchema), settling: TickSchema.nullable(), outcome: GameOutcomeSchema.nullable(),
});
export type ObservationV2 = DeepReadonly<z.infer<typeof ObservationV2Schema>>;

export const EntrantSchema = z.object({
  id: z.string(), name: z.string(), avatar: z.string().nullable(), kind: z.enum(['human', 'bot']),
  strategySha256: z.string().regex(/^[\da-f]{64}$/i).nullable().optional(),
});
export const RoundMetadataSchema = z.object({
  roundIndex: TickSchema, seed: SeedSchema, rotation: z.int().nonnegative(), mapStyle: MazeStyleSchema, ticks: TickSchema,
  digest: z.string().regex(/^[\da-f]{8}$/i), outcome: GameOutcomeSchema, eliminations: z.array(EliminationRecordSchema),
  stats: z.array(TankStatsSchema.extend({ level: z.int(), alive: z.boolean() })),
});
export const ReplayRoundV2Schema = RoundMetadataSchema.extend({
  version: EngineVersionSchema, modeId: ModeIdSchema, modeConfig: MetadataSchema.optional(),
  bots: z.array(EntrantSchema), hz: z.int().positive(),
  // Each change applies before stepping from the first column's tick.
  inputs: z.array(z.array(z.int().nonnegative()).min(2)).min(1),
});
export type ReplayRoundV2 = z.infer<typeof ReplayRoundV2Schema>;
export const MatchReportV2Schema = z.object({
  version: EngineVersionSchema, id: z.string(), startedAt: z.string(), modeId: ModeIdSchema, modeConfig: MetadataSchema.optional(),
  seed: SeedSchema, bots: z.array(EntrantSchema), count: TickSchema, rounds: z.array(RoundMetadataSchema),
  summary: z.object({ wins: z.array(TickSchema), draws: TickSchema, totals: z.array(TankStatsSchema) }),
});
export type MatchReportV2 = z.infer<typeof MatchReportV2Schema>;
