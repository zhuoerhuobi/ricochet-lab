import { useCallback, useEffect, useRef } from 'react';
import { idle, type Drive } from './joystick';

export function useKeyboardControls(
  enabled: boolean,
  send: (action: Drive) => void,
  fullscreen: () => void,
  shortcuts = true,
) {
  const handlers = useRef({ send, fullscreen });
  handlers.current = { send, fullscreen };
  const touch = useRef(idle),
    keys = useRef(new Set<string>()),
    last = useRef('');
  const emit = useCallback(
    (force = false) => {
      if (!enabled) return;
      const down = (...codes: string[]) => Number(codes.some(k => keys.current.has(k)));
      const clamp = (v: number) => Math.max(-1, Math.min(1, v));
      const action = {
        move: clamp(touch.current.move + down('KeyW', 'ArrowUp') - down('KeyS', 'ArrowDown')),
        turn: clamp(touch.current.turn + down('KeyD', 'ArrowRight') - down('KeyA', 'ArrowLeft')),
        fire: touch.current.fire || !!down('Space'),
      };
      const packed = JSON.stringify(action);
      if (force || packed !== last.current) {
        last.current = packed;
        handlers.current.send(action);
      }
    },
    [enabled],
  );
  useEffect(() => {
    const allowed = [
      'KeyW',
      'KeyS',
      'KeyD',
      'KeyA',
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
      'Space',
    ];
    function handle(e: KeyboardEvent) {
      if (
        !shortcuts ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        (e.target instanceof HTMLElement &&
          e.target.closest('input,textarea,select,[contenteditable=true],dialog'))
      )
        return;
      if (e.code === 'KeyF') {
        if (e.type === 'keydown' && !e.repeat) handlers.current.fullscreen();
        return;
      }
      if (
        !enabled ||
        !allowed.includes(e.code) ||
        (e.code === 'Space' && e.target instanceof HTMLButtonElement)
      )
        return;
      e.preventDefault();
      if (e.type === 'keydown') keys.current.add(e.code);
      else keys.current.delete(e.code);
      emit();
    }
    const reset = () => {
      keys.current.clear();
      touch.current = idle;
      emit();
    };
    const visibility = () => {
      if (document.hidden) reset();
    };
    window.addEventListener('keydown', handle);
    window.addEventListener('keyup', handle);
    window.addEventListener('blur', reset);
    document.addEventListener('visibilitychange', visibility);
    const timer = enabled
      ? window.setInterval(() => {
          if (!document.hidden) emit(true);
        }, 450)
      : 0;
    return () => {
      clearInterval(timer);
      window.removeEventListener('keydown', handle);
      window.removeEventListener('keyup', handle);
      window.removeEventListener('blur', reset);
      document.removeEventListener('visibilitychange', visibility);
      reset();
      last.current = '';
    };
  }, [enabled, shortcuts, emit]);
  return useCallback(
    (action: Drive) => {
      touch.current = action;
      emit();
    },
    [emit],
  );
}
