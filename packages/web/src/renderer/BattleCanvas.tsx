import { useEffect, useRef } from 'react';
import type { GameState, Replay } from '@ricochet/engine';
import type { GameEvent } from '@ricochet/shared';
import { audio } from '../audio/sound';
import { onPreference, storage } from '../lib/storage';
import { FieldRenderer } from './field-renderer';
import type { FieldFeed } from './feed';
import type { Roster } from './palette';

type Source =
  | { feed: FieldFeed }
  | { replay: Replay; roster?: Roster }
  | { game: GameState; events: readonly GameEvent[]; roster: Roster };
export function BattleCanvas(props: Source & { label?: string; muted?: boolean; fitPortrait?: boolean }) {
  const element = useRef<HTMLCanvasElement>(null),
    current = useRef(props);
  current.current = props;
  const feed = 'feed' in props ? props.feed : undefined;
  useEffect(() => {
    if (props.muted) return;
    const stop = audio.playing();
    const play = (events: readonly GameEvent[], width: number) => events.forEach(e => audio.play(e, width));
    feed?.listeners.add(play);
    return () => {
      feed?.listeners.delete(play);
      stop();
    };
  }, [feed, props.muted]);
  useEffect(() => {
    const node = element.current!,
      view = new FieldRenderer(node, props.fitPortrait);
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let shake = storage.preference('screenShake'),
      raf = 0,
      width = node.clientWidth,
      height = node.clientHeight;
    const off = onPreference(() => {
      shake = storage.preference('screenShake');
    });
    const resize = new ResizeObserver(([entry]) => {
      if (entry) {
        width = entry.contentRect.width;
        height = entry.contentRect.height;
      }
    });
    resize.observe(node);
    function paint(now: number) {
      const p = current.current;
      if (width && height && !document.hidden) {
        view.resize(width, height, window.devicePixelRatio || 1);
        if ('feed' in p) view.drawLive(p.feed, p.feed.fraction(now), shake && !reducedMotion.matches);
        else if ('replay' in p) view.drawReplay(p.replay, p.roster, shake);
        else view.drawGame(p.game, p.events, p.roster, shake);
      }
      raf = requestAnimationFrame(paint);
    }
    const debug = () => {
      const p = current.current;
      const g = 'feed' in p ? p.feed.frame : 'replay' in p ? p.replay.game : p.game;
      const m = 'feed' in p ? p.feed.map : 'replay' in p ? p.replay.game.map : p.game.map;
      return JSON.stringify({
        origin: '左上，x 向右，y 向下',
        map: m && { seed: m.seed, cols: m.cols, rows: m.rows, walls: m.walls },
        tick: g?.tick,
        tanks: g?.tanks.map(({ id, x, y, heading, alive, level, cooldown }) => ({
          id,
          x,
          y,
          heading,
          alive,
          level,
          cooldown,
        })),
        bullets: g?.bullets,
        zones: g?.zones,
        pickups: g?.pickups,
        outcome: g?.outcome,
      });
    };
    const host = window as Window & { render_game_to_text?: () => string };
    host.render_game_to_text = debug;
    raf = requestAnimationFrame(paint);
    return () => {
      if (host.render_game_to_text === debug) delete host.render_game_to_text;
      cancelAnimationFrame(raf);
      resize.disconnect();
      off();
      view.dispose();
    };
  }, [feed]);
  return (
    <canvas ref={element} className="battle-canvas" role="img" aria-label={props.label ?? '实时战术沙盘'} />
  );
}
