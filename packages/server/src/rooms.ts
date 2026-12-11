import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Worker } from 'node:worker_threads';
import { packAction } from '@ricochet/engine';
import { RoomWsClientMessage, type CreateRoom, type CreatedRoomDto, type GameOutcome, type JoinedRoomDto, type JoinRoom, type LiveFrameDto,
  type LobbyWsServerEvent, type QuickPlay, type QuickPlayDto, type RoomDetailDto, type RoomSeatDto, type RoomSummaryDto, type RoomWsServerEvent } from '@ricochet/shared';
import type { WebSocket } from 'ws';
import { newToken, requireTank, type Actor } from './auth.js';
import type { Catalog } from './catalog.js';
import { now } from './db/database.js';
import { ApiError, conflict, forbidden, formatError, missing } from './errors.js';
import { Matches, type Participant } from './matches.js';
import { modeOptions, newSeed } from './modes.js';
import { botParticipant } from './training.js';
import { spawnRunner, type RoomMessage, type RoundMessage } from './workers/runner.js';

interface Seat { id: string; token: string; sequence: number; kind: 'human' | 'bot'; name: string; avatar: string | null; tankId: string | null; pilotId: string | null }
interface Run { worker: Worker; exited: Promise<void>; rejectStart: (error: Error) => void; watchdog: NodeJS.Timeout }
interface Room {
  id: string; name: string; createdAt: string; capacity: number; password: Buffer | null; host: string; spectator: string;
  status: RoomSummaryDto['status']; modeId: string; modeConfig: Record<string, unknown>; seed: number; creator: string | null;
  kind: 'room' | 'quick'; seats: Seat[]; clients: Map<WebSocket, string | undefined>; matchId: string | null;
  start?: Extract<RoomWsServerEvent, { type: 'start' }>; frame?: LiveFrameDto; outcome?: GameOutcome;
  run?: Run; closing?: Promise<RoomDetailDto>; touched: number;
}
function send(socket: WebSocket, event: RoomWsServerEvent | LobbyWsServerEvent) {
  if (socket.readyState !== socket.OPEN) return;
  if (socket.bufferedAmount > 1024 * 1024) { socket.close(1013, 'Client is too slow'); return; }
  socket.send(JSON.stringify(event));
}
function summary(r: Room): RoomSummaryDto {
  return { id: r.id, name: r.name, capacity: r.capacity, occupied: r.seats.length, modeId: r.modeId, createdAt: r.createdAt, locked: !!r.password, status: r.status };
}
export function detail(r: Room): RoomDetailDto {
  return { ...summary(r), seed: r.seed, modeConfig: r.modeConfig, matchId: r.matchId, seats: r.seats.map((s, side): RoomSeatDto =>
    ({ id: s.id, kind: s.kind, name: s.name, tankId: s.tankId, avatar: s.avatar, side, team: null })) };
}
function waiting(r: Room) { if (r.status !== 'waiting' || r.run) throw conflict('Room is not waiting for seats'); }
export function host(r: Room, token?: string) { if (r.host !== token) throw forbidden(); }
function mayWatch(r: Room, token?: string) {
  return !r.password || token === r.host || token === r.spectator || r.seats.some(s => s.token === token);
}

export class Rooms {
  private rooms = new Map<string, Room>();
  private lobby = new Set<WebSocket>();
  private workers = new Set<Worker>();
  private stopping = false;
  private secret = randomBytes(32);
  private sweep: NodeJS.Timeout;
  constructor(private matches: Matches, private catalog: Catalog, private limit: number) {
    matches.onUpdate = match => this.broadcast({ type: 'match_updated', match });
    this.sweep = setInterval(() => {
      for (const r of this.rooms.values()) if (!r.run && !r.clients.size && Date.now() - r.touched > 3_600_000) void this.close(r);
    }, 60_000).unref();
  }
  private hash(id: string, password: string) { return createHmac('sha256', this.secret).update(id).update(password).digest(); }
  private emit(r: Room, event: RoomWsServerEvent) { for (const socket of r.clients.keys()) send(socket, event); }
  private broadcast(event: LobbyWsServerEvent) { for (const socket of this.lobby) send(socket, event); }
  private changed(r: Room) {
    r.touched = Date.now();
    this.emit(r, { type: 'room', room: detail(r) });
    this.broadcast({ type: 'room_updated', room: summary(r) });
  }
  list() { return [...this.rooms.values()].filter(r => r.status !== 'closed').reverse().map(summary); }
  get(id: string) {
    const r = this.rooms.get(id);
    if (!r || r.status === 'closed') throw missing('Room');
    return r;
  }
  private create(body: CreateRoom, creator: string | null, kind: Room['kind']): Room {
    if (this.stopping) throw new ApiError(503, 'STOPPING', 'Server is stopping');
    const id = randomUUID();
    const r: Room = { id, name: body.name ?? '自由对战', capacity: body.capacity ?? 6, password: body.password ? this.hash(id, body.password) : null,
      host: newToken(), spectator: newToken(), seed: body.seed ?? newSeed(), status: 'waiting', createdAt: now(), creator, kind,
      ...modeOptions(body.modeId, body.modeConfig), seats: [], clients: new Map(), matchId: null, touched: Date.now() };
    this.rooms.set(id, r);
    this.changed(r);
    return r;
  }
  open(body: CreateRoom, creator: string | null): CreatedRoomDto {
    const r = this.create(body, creator, 'room');
    return { room: detail(r), hostToken: r.host };
  }
  join(r: Room, actor: Actor, token: string | undefined, body: JoinRoom): JoinedRoomDto {
    if (r.password && !mayWatch(r, token) && !timingSafeEqual(r.password, this.hash(r.id, body.password ?? ''))) throw forbidden();
    if (body.kind === 'spectator') return { room: detail(r), seatId: null, seatToken: r.spectator };
    waiting(r);
    if (r.seats.length >= r.capacity) throw conflict('Room is full');
    const tank = body.tankId ? this.catalog.tank(body.tankId) : undefined;
    if (body.kind === 'bot' && token !== r.host) requireTank(actor, tank!.id, tank!.pilotId);
    const pilot = body.kind === 'human' && actor.pilotId ? this.catalog.pilot(actor.pilotId) : undefined;
    const seat: Seat = { id: randomUUID(), token: newToken(), sequence: -1, kind: body.kind, tankId: tank?.id ?? null,
      name: (body.kind === 'human' ? body.name ?? pilot?.name : undefined) ?? tank?.name ?? '匿名车手',
      avatar: tank?.avatar ?? pilot?.avatar ?? null, pilotId: body.kind === 'bot' ? tank!.pilotId : actor.pilotId };
    r.seats.push(seat);
    this.changed(r);
    return { room: detail(r), seatId: seat.id, seatToken: seat.token };
  }
  leave(r: Room, token?: string, seatId?: string) {
    waiting(r);
    const i = r.seats.findIndex(s => token === r.host ? s.id === seatId : s.token === token);
    if (i < 0) throw token === r.host ? missing('Seat') : forbidden();
    const [removed] = r.seats.splice(i, 1);
    if (r.password) for (const [client, credential] of r.clients) if (credential === removed!.token) {
      r.clients.delete(client);
      client.close(4403, 'Seat removed');
    }
    this.changed(r);
    return detail(r);
  }
  private roster(r: Room): Participant[] {
    return r.seats.map((s, i) => {
      if (s.kind === 'bot') {
        const participant = botParticipant(this.catalog, s.tankId!);
        participant.entrant.name = s.name;
        participant.entrant.avatar = s.avatar;
        return participant;
      }
      return { entrant: { id: s.tankId ?? s.pilotId ?? 'human-' + i, name: s.name, avatar: s.avatar, kind: 'human' },
        tankId: s.tankId, pilotId: s.pilotId, sha256: null };
    });
  }
  async start(r: Room) {
    if (this.stopping) throw new ApiError(503, 'STOPPING', 'Server is stopping');
    waiting(r);
    if (r.seats.length < 2) throw conflict('At least two seats are required');
    if (this.workers.size >= this.limit) throw new ApiError(429, 'ROOM_WORKERS_FULL', 'All room workers are busy');
    const work = this.matches.create({ ...r, rounds: 1, participants: this.roster(r) });
    r.matchId = work.id;
    try {
      this.matches.running(work);
      const worker = spawnRunner('room', { work });
      this.workers.add(worker);
      let result: RoundMessage | undefined, failure: Error | undefined;
      await new Promise<void>((resolve, reject) => {
        const watchdog = setTimeout(() => { failure = new Error('Room worker timed out'); void worker.terminate(); }, 30_000);
        const exited = new Promise<void>(done => worker.once('exit', () => done()));
        const run = r.run = { worker, watchdog, exited, rejectStart: reject };
        worker.on('message', (msg: RoomMessage) => {
          if (r.run !== run) return;
          watchdog.refresh();
          if (msg.type === 'ready') {
            r.start = msg.start; r.frame = msg.frame; r.status = 'running';
            this.changed(r); this.emit(r, msg.start); this.emit(r, { type: 'frame', frame: msg.frame });
            resolve();
          } else if (msg.type === 'frame') {
            r.frame = msg.frame;
            this.emit(r, msg);
          } else result = msg;
        });
        worker.once('error', error => { failure = error; });
        worker.once('exit', code => {
          clearTimeout(watchdog);
          this.workers.delete(worker);
          if (r.run !== run) return;
          r.run = undefined;
          try {
            if (failure || code || !result) throw failure ?? new Error('Room worker exited before the result');
            this.matches.complete(work, [result.round], result.bots);
            r.outcome = result.round.outcome; r.status = 'complete';
            this.changed(r);
            this.emit(r, { type: 'done', matchId: work.id, outcome: r.outcome });
          } catch (error) {
            this.failed(r, work.id, error);
            reject(error);
          }
        });
      });
    } catch (error) {
      if (r.status !== 'closed' && r.status !== 'failed') this.failed(r, work.id, error);
      throw error;
    }
    return detail(r);
  }
  private failed(r: Room, matchId: string, cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause);
    this.matches.fail(matchId, message);
    r.status = 'failed';
    this.changed(r);
    this.emit(r, { type: 'error', error: { code: 'ROOM_FAILED', message } });
  }
  async quick(body: QuickPlay, actor: Actor): Promise<QuickPlayDto> {
    const ids = body.opponentTankIds ?? ['practice-' + (body.difficulty ?? 'easy')], kind = body.seatKind ?? 'human';
    const pilotTank = body.pilotTankId ?? body.tankId ?? (actor.pilotId ? this.catalog.pilot(actor.pilotId).selectedTankId : null);
    if (kind === 'bot') {
      if (!pilotTank) throw new ApiError(400, 'TANK_REQUIRED', 'A bot driver needs a tank');
      requireTank(actor, pilotTank, this.catalog.tank(pilotTank).pilotId);
    }
    for (const id of ids) this.catalog.tank(id);
    if (this.workers.size >= this.limit) throw new ApiError(429, 'ROOM_WORKERS_FULL', 'All room workers are busy');
    const r = this.create({ ...body, capacity: ids.length + 1 }, actor.pilotId, 'quick');
    try {
      const seat = this.join(r, actor, r.host, kind === 'bot' ? { kind, tankId: pilotTank! }
        : { kind, name: body.pilotName, tankId: pilotTank ?? undefined });
      for (const tankId of ids) this.join(r, actor, r.host, { kind: 'bot', tankId });
      return { room: await this.start(r), hostToken: r.host, seatId: seat.seatId!, seatToken: seat.seatToken };
    } catch (error) { await this.close(r); throw error; }
  }
  rematch(r: Room) {
    if (r.status !== 'complete' && r.status !== 'failed') throw conflict('Match has not finished');
    let seed = newSeed();
    if (seed === r.seed) seed = (seed + 1) >>> 0;
    Object.assign(r, { seed, status: 'waiting', start: undefined, frame: undefined, outcome: undefined, matchId: null });
    for (const s of r.seats) s.sequence = -1;
    this.changed(r);
    return detail(r);
  }
  close(r: Room): Promise<RoomDetailDto> {
    if (r.closing) return r.closing;
    r.status = 'closed';
    this.emit(r, { type: 'room', room: detail(r) });
    this.broadcast({ type: 'room_removed', roomId: r.id });
    for (const socket of r.clients.keys()) socket.close(1000, 'Room closed');
    const run = r.run;
    r.run = undefined;
    r.closing = (async () => {
      if (run) {
        clearTimeout(run.watchdog);
        run.rejectStart(conflict('Room closed'));
        run.worker.postMessage({ type: 'cancel' });
        const timeout = setTimeout(() => void run.worker.terminate(), 1000);
        try { await run.exited; } finally { clearTimeout(timeout); }
        this.matches.fail(r.matchId!, 'Room closed');
      }
      this.rooms.delete(r.id);
      return detail(r);
    })();
    return r.closing;
  }
  connectLobby(socket: WebSocket) {
    this.lobby.add(socket);
    socket.once('close', () => this.lobby.delete(socket));
    send(socket, { type: 'rooms', rooms: this.list() });
  }
  connect(id: string, token: string | undefined, socket: WebSocket) {
    let r: Room;
    try {
      r = this.get(id);
      if (!mayWatch(r, token)) throw forbidden();
    } catch (error) {
      send(socket, { type: 'error', ...formatError(error).body });
      socket.close(error instanceof ApiError && error.statusCode === 404 ? 4404 : 4403);
      return;
    }
    r.clients.set(socket, token);
    socket.once('close', () => r.clients.delete(socket));
    socket.on('message', async data => {
      try {
        let json: unknown;
        try { json = JSON.parse(data.toString()); } catch { throw new ApiError(400, 'INVALID_MESSAGE', 'Expected a JSON message'); }
        const msg = RoomWsClientMessage.parse(json);
        if (msg.type === 'start') { host(r, token); await this.start(r); }
        else if (msg.type === 'input') {
          const side = r.seats.findIndex(s => s.token === token && s.kind === 'human');
          if (side < 0) throw forbidden();
          if (!r.run || r.status !== 'running' || r.frame?.outcome) throw conflict('Room is not running');
          const seat = r.seats[side]!;
          if (msg.sequence <= seat.sequence) return;
          seat.sequence = msg.sequence;
          r.run.worker.postMessage({ type: 'input', side, action: packAction(msg.action) });
        } else throw new ApiError(400, 'UNSUPPORTED_MESSAGE', 'Unsupported room message');
      } catch (error) { send(socket, { type: 'error', ...formatError(error).body }); }
    });
    send(socket, { type: 'room', room: detail(r) });
    if (r.status === 'running' && r.start && r.frame) { send(socket, r.start); send(socket, { type: 'frame', frame: r.frame }); }
    if (r.status === 'complete') send(socket, { type: 'done', matchId: r.matchId!, outcome: r.outcome! });
  }
  async shutdown() {
    this.stopping = true;
    clearInterval(this.sweep);
    await Promise.all([...this.rooms.values()].map(r => this.close(r)));
    for (const client of this.lobby) client.close(1001, 'Server stopping');
  }
}
