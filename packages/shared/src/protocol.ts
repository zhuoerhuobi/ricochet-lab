import { z } from 'zod';
import {
  ActionInputSchema, BulletSnapshotSchema, EngineVersionSchema, EntrantSchema, GameEventSchema,
  GameOutcomeSchema, MazeMapSchema, MazeStyleSchema, MetadataSchema, ModeIdSchema, PickupStateSchema,
  ReplayRoundV2Schema, SeedSchema, TankSnapshotSchema, TickSchema, ViewRulesSchema, ZoneStateSchema,
} from './domain.js';

const id = z.string().min(1);
const name = z.string().trim().min(1);
const avatar = z.string().nullable();
const sha = z.string().regex(/^[0-9a-f]{64}$/i);
const capacity = z.int().min(2).max(6);
export const DifficultySchema = z.enum(['easy', 'medium', 'hard']);
export const MatchKindSchema = z.enum(['quick', 'room', 'training', 'ranked']);
const modeOptions = { modeId: ModeIdSchema.optional(), modeConfig: MetadataSchema.optional() };
const playerRange = z.object({ min: z.int().positive(), max: z.int().positive() });

export const PilotProfileDto = z.object({ id, name, avatar, selectedTankId: id.nullable() });
export type PilotProfileDto = z.infer<typeof PilotProfileDto>;
export const BootstrapPilotSchema = z.object({ display_name: name.optional(), name: name.optional() });
export const UpdatePilotSchema = z.object({ name: name.optional(), selectedTankId: id.nullable().optional() });
export const CreateTankSchema = z.object({ id: id.optional(), name, avatar: avatar.optional(), difficulty: DifficultySchema.optional() });
export type CreateTank = z.infer<typeof CreateTankSchema>;
export const RenameTankSchema = z.object({ name });
export type RenameTank = z.infer<typeof RenameTankSchema>;
export const StrategyVersionDto = z.object({ sha256: sha, createdAt: z.string(), size: z.int().nonnegative(),
  versionNo: z.int().positive(), runtime: z.enum(['quickjs', 'module']), note: z.string().nullable() });
export type StrategyVersionDto = z.infer<typeof StrategyVersionDto>;
export const TankDto = z.object({ id, name, avatar, pilotId: id.nullable(), strategySha256: sha.nullable(),
  isBuiltin: z.boolean(), difficulty: DifficultySchema.nullable(), versionNo: z.int().positive(), updatedAt: z.string() });
export type TankDto = z.infer<typeof TankDto>;
export const RollbackStrategySchema = z.union([z.object({ sha256: sha }), z.object({ versionNo: z.int().positive() })]);
export type RollbackStrategy = z.infer<typeof RollbackStrategySchema>;
export const PublishStrategySchema = z.object({ source: z.string(), note: z.string().optional() });
export const WorkshopTrialSchema = PublishStrategySchema.extend({ opponentTankId: id.optional(), seed: SeedSchema.optional(), modeId: ModeIdSchema.optional() });
export type PilotGarageDto = { pilot: PilotProfileDto; tanks: TankDto[] };
export type PilotSessionDto = PilotGarageDto & { token: string };
export type BootstrapPilotDto = PilotSessionDto | (PilotGarageDto & { authenticated: true });
export type TankRevisionDto = { tank: TankDto; version: StrategyVersionDto };
export type TankDetailDto = { tank: TankDto; versions: StrategyVersionDto[] };
export type TankStrategyDto = TankRevisionDto & { source: string | null };

export const CreateRoomSchema = z.object({
  name: name.optional(), capacity: capacity.optional(), password: z.string().optional(), seed: SeedSchema.optional(), ...modeOptions,
});
export type CreateRoom = z.infer<typeof CreateRoomSchema>;
export const JoinRoomSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human'), name: name.optional(), tankId: id.optional(), password: z.string().optional() }),
  z.object({ kind: z.literal('bot'), tankId: id, password: z.string().optional() }),
  z.object({ kind: z.literal('spectator'), password: z.string().optional() }),
]);
export type JoinRoom = z.infer<typeof JoinRoomSchema>;
export const QuickPlaySchema = z.object({ tankId: id.optional(), opponentTankIds: z.array(id).min(1).max(5).optional(),
  difficulty: DifficultySchema.optional(), seatKind: z.enum(['human', 'bot']).optional(),
  pilotTankId: id.optional(), pilotName: name.optional(), seed: SeedSchema.optional(), ...modeOptions });
export type QuickPlay = z.infer<typeof QuickPlaySchema>;
export const RoomSeatDto = z.object({
  id, side: z.int().nonnegative(), kind: z.enum(['bot', 'human']), name, tankId: id.nullable(), avatar, team: z.int().nullable(),
});
export type RoomSeatDto = z.infer<typeof RoomSeatDto>;
export const RoomSummaryDto = z.object({
  id, name, createdAt: z.string(), modeId: ModeIdSchema, capacity, occupied: TickSchema, locked: z.boolean(),
  status: z.enum(['waiting', 'running', 'complete', 'closed', 'failed']),
});
export type RoomSummaryDto = z.infer<typeof RoomSummaryDto>;
export const RoomDetailDto = RoomSummaryDto.extend({
  seed: SeedSchema, modeConfig: MetadataSchema, seats: z.array(RoomSeatDto), matchId: id.nullable(),
});
export type RoomDetailDto = z.infer<typeof RoomDetailDto>;
export type CreatedRoomDto = { room: RoomDetailDto; hostToken: string };
export type JoinedRoomDto = { room: RoomDetailDto; seatId: string | null; seatToken: string };
export type QuickPlayDto = CreatedRoomDto & JoinedRoomDto & { seatId: string };

export const LaunchTrainingSchema = z.object({
  tanks: z.array(id).min(2).max(6), rounds: z.int().min(1).max(1000), jobs: z.int().positive().optional(), seed: SeedSchema.optional(), ...modeOptions,
});
export type LaunchTraining = z.infer<typeof LaunchTrainingSchema>;
export const MatchSummaryDto = z.object({
  id, modeId: ModeIdSchema, seed: SeedSchema, startedAt: z.string(), bots: z.array(EntrantSchema),
  status: z.enum(['queued', 'running', 'complete', 'failed']), count: TickSchema, done: TickSchema,
  wins: z.array(TickSchema), draws: TickSchema, matchKind: MatchKindSchema,
  finishedAt: z.string().nullable(), error: z.string().nullable(),
});
export type MatchSummaryDto = z.infer<typeof MatchSummaryDto>;
export const TrialResultDto = z.object({
  sha256: sha, round: ReplayRoundV2Schema,
  seed: SeedSchema.optional(), ticks: TickSchema.optional(), outcome: GameOutcomeSchema.optional(),
  digest: z.string().optional(), strategySha256: sha.optional(),
});
export type TrialResultDto = z.infer<typeof TrialResultDto>;
export const WorkshopTrialResponseDto = TrialResultDto.extend({ ok: z.literal(true) });
export type WorkshopTrialResponseDto = z.infer<typeof WorkshopTrialResponseDto>;
export const RankedPreviewRowDto = z.object({
  rank: z.int().positive(), tankId: id, name, avatar, wins: TickSchema, draws: TickSchema, losses: TickSchema,
  gamesPlayed: TickSchema, winRate: z.number().min(0).max(1), kills: TickSchema, upgrades: TickSchema,
});
export type RankedPreviewRowDto = z.infer<typeof RankedPreviewRowDto>;
export type RankedPreviewDto = { season: { id: string; name: string; status: 'upcoming' | 'active' | 'ended' }; modeId: string; rows: RankedPreviewRowDto[] };
export const ModeInfoDto = z.object({ id: ModeIdSchema, name, playerRange, defaultConfig: MetadataSchema });
export type ModeInfoDto = z.infer<typeof ModeInfoDto>;
export const RulesDescriptorDto = z.object({
  version: EngineVersionSchema, mode: ModeInfoDto.extend({ config: MetadataSchema, rules: MetadataSchema }),
  rules: ViewRulesSchema, players: playerRange, units: z.record(z.string(), z.string()),
  action: z.object({ move: z.string(), turn: z.string(), fire: z.string() }),
  map: z.object({
    cellSize: z.number(), styles: z.array(MazeStyleSchema),
    dimensionsByPlayerCount: z.record(z.string(), z.array(z.tuple([z.number(), z.number()]))),
    dimensionOrder: z.tuple([z.literal('cols'), z.literal('rows')]),
  }),
  combat: z.record(z.string(), z.string()),
  outcome: z.object({ victory: z.string(), timeout: z.string(), reasons: z.record(z.string(), z.string()) }),
});
export type RulesDescriptorDto = z.infer<typeof RulesDescriptorDto>;
export const ApiErrorDto = z.object({ error: z.object({ code: id, message: z.string(), details: z.unknown().optional() }) });
export type ApiErrorDto = z.infer<typeof ApiErrorDto>;

// Static map, mode metadata and tank statistics are sent separately from live frames.
const liveTank = TankSnapshotSchema.pick({
  id: true, team: true, x: true, y: true, vx: true, vy: true, heading: true, headingDelta: true, cooldown: true,
  alive: true, level: true, maxShots: true, shotsPerFire: true, effects: true,
}).extend({ distance: z.number().nonnegative() });
const liveBullet = BulletSnapshotSchema;
export const LiveFrameDto = z.object({
  tick: TickSchema, tanks: z.array(liveTank), bullets: z.array(liveBullet), zones: z.array(ZoneStateSchema),
  pickups: z.array(PickupStateSchema), settling: TickSchema.nullable(), outcome: GameOutcomeSchema.nullable(), events: z.array(GameEventSchema),
});
export type LiveFrameDto = z.infer<typeof LiveFrameDto>;
const wsError = ApiErrorDto.extend({ type: z.literal('error') });
export const LobbyWsServerEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('rooms'), rooms: z.array(RoomSummaryDto) }),
  z.object({ type: z.literal('room_updated'), room: RoomSummaryDto }),
  z.object({ type: z.literal('room_removed'), roomId: id }),
  z.object({ type: z.literal('match_updated'), match: MatchSummaryDto }), wsError,
]);
export type LobbyWsServerEvent = z.infer<typeof LobbyWsServerEvent>;
export const RoomWsClientMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('input'), sequence: TickSchema, action: ActionInputSchema }),
  z.object({ type: z.literal('ready'), ready: z.boolean() }), z.object({ type: z.literal('start') }),
]);
export type RoomWsClientMessage = z.infer<typeof RoomWsClientMessage>;
export const RoomWsServerEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('room'), room: RoomDetailDto }),
  z.object({ type: z.literal('start'), map: MazeMapSchema, modeId: ModeIdSchema, modeConfig: MetadataSchema }),
  z.object({ type: z.literal('frame'), frame: LiveFrameDto }),
  z.object({ type: z.literal('done'), matchId: id, outcome: GameOutcomeSchema }), wsError,
]);
export type RoomWsServerEvent = z.infer<typeof RoomWsServerEvent>;

export {
  ApiErrorDto as ApiErrorDtoSchema, LiveFrameDto as LiveFrameDtoSchema, MatchSummaryDto as MatchSummaryDtoSchema,
  LobbyWsServerEvent as LobbyWsServerEventSchema, ModeInfoDto as ModeInfoDtoSchema, PilotProfileDto as PilotProfileDtoSchema,
  RankedPreviewRowDto as RankedPreviewRowDtoSchema, RoomDetailDto as RoomDetailDtoSchema, RoomSeatDto as RoomSeatDtoSchema,
  RoomSummaryDto as RoomSummaryDtoSchema, RoomWsClientMessage as RoomWsClientMessageSchema, RoomWsServerEvent as RoomWsServerEventSchema,
  RulesDescriptorDto as RulesDescriptorDtoSchema, StrategyVersionDto as StrategyVersionDtoSchema, TankDto as TankDtoSchema,
  TrialResultDto as TrialResultDtoSchema,
};
