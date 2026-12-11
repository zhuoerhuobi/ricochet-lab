import { useEffect, useRef, useState, type PointerEvent as PE } from 'react';
import { Icon } from '../components/ui';
import { storage } from '../lib/storage';
import { idle, joystickVector, type Drive } from './joystick';

export function TouchControls({
  mode,
  ammoReady,
  ammoMax,
  onChange,
}: {
  ammoReady: number;
  ammoMax: number;
  mode: 'joystick' | 'dpad';
  onChange: (drive: Drive) => void;
}) {
  const pointers = useRef(new Map<number, string>()),
    vector = useRef({ move: 0, turn: 0 });
  const [thumb, setThumb] = useState([0, 0]),
    [pressed, setPressed] = useState<string[]>([]);
  const callback = useRef(onChange);
  callback.current = onChange;
  function emit() {
    const values = [...pointers.current.values()],
      held = (key: string) => +values.includes(key);
    setPressed(values);
    callback.current({
      move: vector.current.move + held('up') - held('down'),
      turn: vector.current.turn + held('right') - held('left'),
      fire: !!held('fire'),
    });
  }
  useEffect(() => {
    function reset() {
      pointers.current.clear();
      vector.current = { move: 0, turn: 0 };
      setThumb([0, 0]);
      setPressed([]);
      callback.current(idle);
    }
    const visibility = () => {
      if (document.hidden) reset();
    };
    window.addEventListener('blur', reset);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      reset();
      window.removeEventListener('blur', reset);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [mode]);
  function move(e: PE<HTMLElement>) {
    if (pointers.current.get(e.pointerId) !== 'stick') return;
    const r = e.currentTarget.getBoundingClientRect(),
      radius = r.width * 0.34;
    const x = e.clientX - r.left - r.width / 2,
      y = e.clientY - r.top - r.height / 2;
    const limit = Math.min(1, radius / (Math.hypot(x, y) || 1));
    vector.current = joystickVector(x, y, radius);
    setThumb([x * limit, y * limit]);
    emit();
  }
  function bind(name: string) {
    const release = (e: PE<HTMLElement>) => {
      if (!pointers.current.delete(e.pointerId)) return;
      if (name === 'stick') {
        vector.current = { move: 0, turn: 0 };
        setThumb([0, 0]);
      }
      emit();
    };
    return {
      onPointerDown: (e: PE<HTMLElement>) => {
        e.preventDefault();
        if (name === 'stick' && [...pointers.current.values()].includes(name)) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        pointers.current.set(e.pointerId, name);
        if (name === 'stick') move(e);
        else emit();
      },
      onPointerMove: move,
      onPointerUp: release,
      onPointerCancel: release,
      onLostPointerCapture: release,
    };
  }
  function button(key: string, label: string, aria: string) {
    return (
      <button
        type="button"
        aria-label={aria}
        className={'direction-' + key}
        data-pressed={pressed.includes(key)}
        {...bind(key)}
      >
        {label}
      </button>
    );
  }
  return (
    <div className="thumb-deck" aria-label="触屏驾驶">
      {mode === 'joystick' ? (
        <div className="stick" aria-label="方向摇杆" {...bind('stick')}>
          {pressed.includes('stick') && Math.hypot(thumb[0]!, thumb[1]!) > 4 && (
            <i style={{ transform: 'rotate(' + Math.atan2(thumb[1]!, thumb[0]!) + 'rad)' }} />
          )}
          <span style={{ transform: 'translate(' + thumb[0] + 'px,' + thumb[1] + 'px)' }} />
        </div>
      ) : (
        <div className="dpad">
          {button('left', '◀', '左转')}
          {button('right', '▶', '右转')}
          {button('up', '▲', '前进')}
          {button('down', '▼', '倒车')}
        </div>
      )}
      <button
        className="control-mode"
        onClick={() => storage.prefer('touchControlMode', mode === 'joystick' ? 'dpad' : 'joystick')}
      >
        {mode === 'joystick' ? '摇杆' : '方向'}
      </button>
      <button
        className="fire-pad"
        aria-label="开火"
        data-empty={!ammoReady}
        data-pressed={pressed.includes('fire')}
        {...bind('fire')}
      >
        <svg className="ammo-ring" aria-hidden="true" viewBox="0 0 100 100">
          {Array.from({ length: ammoMax }, (_, i) => (
            <circle
              key={i}
              cx="50"
              cy="50"
              r="47"
              fill="none"
              stroke={i < ammoReady ? '#e3fa75' : '#343d30'}
              strokeWidth="4"
              pathLength="100"
              strokeDasharray={`${90 / ammoMax} 100`}
              transform={`rotate(${-90 + (360 * i) / ammoMax} 50 50)`}
            />
          ))}
        </svg>
        <Icon name="crosshair" size={25} />
        开火
      </button>
    </div>
  );
}
