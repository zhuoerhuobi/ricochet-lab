import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { messageOf } from '../lib/api';

const paths = {
  home: 'M3 11l9-8 9 8 M5 10v11h5v-7h4v7h5V10',
  crosshair: 'M12 4a8 8 0 1 0 .1 0 M12 1v6m0 10v6M1 12h6m10 0h6',
  gamepad: 'M7 7h10q3 0 4 6l1 4q0 4-4 2l-3-3H9l-3 3q-4 2-4-2l1-4q1-6 4-6z M5 11h6m-3-3v6m7-3h1m2 2h1',
  code: 'm7 7-5 5 5 5m10-10 5 5-5 5m-4-14-3 18',
  history: 'M3 4v6h6 M4 9a9 9 0 1 1 0 8 M12 7v6l4 2',
  share: 'm9 8 7-4m-7 11 7 4 M8 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z M18 2a2 2 0 1 0 .1 0m0 16a2 2 0 1 0 .1 0',
  shield: 'm12 2 8 3v7q0 6-8 10-8-4-8-10V5z',
  sword: 'm4 20 4-4m-4-3 7 7m-4-5L17 4l4-1-1 5L10 18',
  chevronRight: 'm9 5 7 7-7 7',
  swap: 'M3 8h16l-4-4m6 12H5l4 4',
  rooms: 'M3 4h7v7H3z M14 4h7v7h-7z M3 15h7v6H3z M14 15h7v6h-7z',
  workshop: 'M4 17l8-8m3-5a5 5 0 0 0-5 6l-7 7a2 2 0 0 0 3 3l7-7a5 5 0 0 0 6-7l-3 3-3-3 3-3z',
  lab: 'M8 3h8m-6 0v7L4 19q-1 2 2 2h12q3 0 2-2l-6-9V3 M7 15h10',
  ranked: 'M4 21v-7h4v7m2 0V9h4v12m2 0V4h4v17 M3 9l4-4 3 1 3-4',
  target: 'M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5 M12 7v10m-5-5h10',
  pilot: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4 21c0-9 16-9 16 0',
  sound: 'M3 9h4l5-5v16l-5-5H3z M16 8q4 4 0 8m3-11q7 7 0 14',
  muted: 'M3 9h4l5-5v16l-5-5H3z M16 9l6 6m0-6-6 6',
  arrow: 'M4 12h15m-6-6 6 6-6 6',
  diagonal: 'M5 19 19 5M8 5h11v11',
  reset: 'M20 8a8 8 0 1 0 0 8m0-13v5h-5',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 7v5l3 2',
  flag: 'M5 21V3m0 1c5-3 9 4 15 0v10c-6 4-10-3-15 0',
  radar: 'M3 19h2v-3H3zm5 0h2v-7H8zm5 0h2V8h-2zm5 0h2V4h-2z',
  lock: 'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3',
  plus: 'M12 5v14M5 12h14',
  expand: 'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
  settings: 'M3 6h7m4 0h7M3 12h12m4 0h2M3 18h3m4 0h11 M10 3v6m5 0v6M6 15v6',
  close: 'm5 5 14 14m0-14L5 19',
  copy: 'M8 8h12v13H8z M16 5V3H3v14h2',
  bolt: 'm14 2-10 12h7l-1 8 10-13h-7z',
  eye: 'M2 12q10-14 20 0-10 14-20 0z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
} as const;
export type IconName = keyof typeof paths;
export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
export function Modal({
  title,
  close,
  children,
}: {
  title: string;
  eyebrow?: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null),
    id = useId();
  useEffect(() => {
    const d = ref.current!,
      previous = document.activeElement;
    d.showModal();
    return () => {
      d.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      onCancel={e => {
        e.preventDefault();
        close();
      }}
      onClick={e => {
        if (e.target === e.currentTarget) {
          const r = e.currentTarget.getBoundingClientRect();
          if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
        }
      }}
    >
      <div className="modal-title">
        <h2 id={id}>{title}</h2>
        <button className="icon-btn" onClick={close} aria-label="关闭">
          <Icon name="close" />
        </button>
      </div>
      {children}
    </dialog>
  );
}
export function useTask() {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    lock = useRef(false);
  async function run(job: () => Promise<unknown>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await job();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return { busy, error, run };
}
export const Notice = ({ text }: { text?: string }) =>
  text ? (
    <p className="notice" role="alert">
      {text}
    </p>
  ) : null;
export function Avatar({ src, name, size = 28 }: { src?: string | null; name: string; size?: number }) {
  return (
    <span className="avatar" style={{ width: size, height: size }} aria-hidden="true">
      {src ? <img src={src} alt="" /> : name.substring(0, 1) || <Icon name="pilot" />}
    </span>
  );
}
export const modeName = (id: string) => (id === 'control-point-ffa' ? '标准据点赛' : id);
export function PageHeading({ title, children }: { kicker: string; title: string; children?: ReactNode }) {
  return (
    <div className="page-heading">
      <h1>{title}</h1>
      {children}
    </div>
  );
}
