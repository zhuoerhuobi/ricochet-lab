import { useEffect, useRef, useState, type PointerEvent as PE } from 'react';
import { idle, joystickVector, type Drive } from './joystick';

export function TouchControls({
  mode,
  onChange,
}: {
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
        className={key === 'fire' ? 'trigger' : ''}
        data-pressed={pressed.includes(key)}
        {...bind(key)}
      >
        {label}
      </button>
    );
  }
  return (
    <div className="touch-controls" aria-label="触屏驾驶">
      {mode === 'joystick' ? (
        <div className="stick" aria-label="方向摇杆" {...bind('stick')}>
          <span style={{ transform: 'translate(' + thumb[0] + 'px,' + thumb[1] + 'px)' }} />
        </div>
      ) : (
        <>
          <div>
            {button('left', '◀', '左转')}
            {button('right', '▶', '右转')}
          </div>
          <div>
            {button('up', '▲', '前进')}
            {button('down', '▼', '倒车')}
          </div>
        </>
      )}
      {button('fire', '开火', '开火')}
    </div>
  );
}
