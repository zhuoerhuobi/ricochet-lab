import type {
  BootstrapPilotDto,
  CreatedRoomDto,
  CreateRoom,
  CreateTank,
  JoinedRoomDto,
  JoinRoom,
  LaunchTraining,
  MatchReportV2,
  MatchSummaryDto,
  ModeInfoDto,
  PilotGarageDto,
  PilotProfileDto,
  PilotSessionDto,
  QuickPlay,
  QuickPlayDto,
  RankedPreviewDto,
  ReplayRoundV2,
  RoomDetailDto,
  RoomSummaryDto,
  RulesDescriptorDto,
  StrategyVersionDto,
  TankDetailDto,
  TankDto,
  TankRevisionDto,
  TankStrategyDto,
  WorkshopTrialResponseDto,
} from '@ricochet/shared';
import { storage } from './storage';

export class ApiClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}
export async function request<T>(
  path: string,
  method = 'GET',
  body?: unknown,
  token = storage.pilotToken(),
): Promise<T> {
  const headers = new Headers();
  if (token) headers.set('Authorization', 'Bearer ' + token);
  const raw = body instanceof Blob;
  if (body !== undefined) headers.set('Content-Type', raw ? body.type || 'application/octet-stream' : 'application/json');
  const response = await fetch('/api/v2' + path, { method, headers, body: raw ? body : JSON.stringify(body) });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new ApiClientError(
      response.status,
      data?.error?.code ?? 'HTTP_ERROR',
      data?.error?.message ?? response.statusText,
    );
  }
  return response.json() as Promise<T>;
}
const part = encodeURIComponent;
const roomPath = (id: string) => '/rooms/' + part(id);
const tankPath = (id: string) => '/tanks/' + part(id);
export type ListedMatch = MatchSummaryDto & { owned: boolean };
export const api = {
  bootstrap: () => request<BootstrapPilotDto>('/pilots/bootstrap', 'POST'),
  me: () => request<PilotGarageDto>('/pilots/me'),
  updatePilot: (patch: Partial<Pick<PilotProfileDto, 'name' | 'selectedTankId'>>) =>
    request<PilotProfileDto>('/pilots/me', 'PATCH', patch),
  tanks: () => request<TankDto[]>('/tanks'),
  tank: (id: string) => request<TankDetailDto>('/tanks/' + part(id)),
  createTank: (body: CreateTank) => request<TankRevisionDto>('/tanks', 'POST', body),
  renameTank: (id: string, name: string) => request<TankDto>(tankPath(id), 'PATCH', { name }),
  tankAvatar: (id: string, image: File) => request<TankDto>(tankPath(id) + '/avatar', 'PUT', image),
  strategy: (id: string) => request<TankStrategyDto>(tankPath(id) + '/strategy'),
  publish: (id: string, source: string, note?: string) =>
    request<TankRevisionDto>(tankPath(id) + '/strategy', 'PUT', { source, note }),
  versions: (id: string) => request<StrategyVersionDto[]>(tankPath(id) + '/versions'),
  rollback: (id: string, versionNo: number) =>
    request<TankRevisionDto>(tankPath(id) + '/rollback', 'POST', { versionNo }),
  recovery: () => request<{ recoveryToken: string; createdAt: string }>('/pilots/me/recovery', 'POST'),
  recover: (recoveryToken: string) => request<PilotSessionDto>('/pilots/recover', 'POST', { recoveryToken }),
  rules: (modeId?: string) => request<RulesDescriptorDto>('/rules' + (modeId ? '?modeId=' + part(modeId) : '')),
  trial: (source: string, opponentTankId: string) =>
    request<WorkshopTrialResponseDto>('/workshop/trial', 'POST', { source, opponentTankId }),
  training: (body: LaunchTraining) => request<MatchSummaryDto>('/training', 'POST', body),
  matches: () => request<ListedMatch[]>('/matches?includeOwnership=1'),
  deleteMatch: (id: string) => request<{ id: string }>('/matches/' + part(id), 'DELETE'),
  ranked: (modeId: string) => request<RankedPreviewDto>('/ranked/preview?modeId=' + part(modeId)),
  modes: () => request<ModeInfoDto[]>('/modes'),
  rooms: () => request<RoomSummaryDto[]>('/rooms'),
  room: (id: string) => request<RoomDetailDto>(roomPath(id)),
  createRoom: (body: CreateRoom) => request<CreatedRoomDto>('/rooms', 'POST', body),
  join: (id: string, body: JoinRoom, token?: string) =>
    request<JoinedRoomDto>(roomPath(id) + '/join', 'POST', body, token),
  leave: (id: string, token: string, seatId?: string) =>
    request<RoomDetailDto>(roomPath(id) + '/leave', 'POST', { seatId }, token),
  roomAction: (id: string, action: 'start' | 'rematch' | 'close', host: string) =>
    request<RoomDetailDto>(roomPath(id) + '/' + action, 'POST', undefined, host),
  quickPlay: (body: QuickPlay) => request<QuickPlayDto>('/quick-play', 'POST', body),
  match: (id: string) => request<MatchSummaryDto>('/matches/' + part(id)),
  report: (id: string) => request<MatchReportV2>('/matches/' + part(id) + '/report'),
  replay: (id: string, round = 1) => request<ReplayRoundV2>('/matches/' + part(id) + '/replays/' + round),
};
export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
