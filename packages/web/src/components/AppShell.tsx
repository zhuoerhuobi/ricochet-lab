import { Suspense, useEffect, useState } from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import { audio } from '../audio/sound';
import { usePilot } from '../lib/pilot';
import { usePreference } from '../lib/hooks';
import { storage } from '../lib/storage';
import { Avatar, Icon, Modal, Notice, useTask } from './ui';

export function AppShell() {
  const { pilot, updatePilot, error, refresh } = usePilot(),
    muted = usePreference('audioMuted');
  const [edit, setEdit] = useState(false),
    [name, setName] = useState(''),
    task = useTask();
  useEffect(() => audio.attach(), []);
  return (
    <>
      <header className="mast">
        <div className="mast-inner">
          <Link className="wordmark" to="/" aria-label="Ricochet Lab 大厅">
            <span className="mark">↯</span> RICOCHET <em>LAB</em>
          </Link>
          <nav aria-label="主导航">
            {[
              ['/', '大厅'],
              ['/rooms', '联机房'],
              ['/workshop', 'AI 工坊'],
              ['/lab', '实验室'],
              ['/ranked', '天梯'],
            ].map(([url, label]) => (
              <NavLink key={url} end={url === '/'} to={url!}>
                {label}
              </NavLink>
            ))}
          </nav>
          <div className="mast-tools">
            <button
              className="icon-btn"
              title={muted ? '开启声音' : '静音'}
              aria-label={muted ? '开启声音' : '静音'}
              aria-pressed={muted}
              onClick={() => {
                storage.prefer('audioMuted', !muted);
                if (muted) void audio.unlock();
              }}
            >
              <Icon name={muted ? 'muted' : 'sound'} />
            </button>
            <button
              className="pilot-badge"
              disabled={!pilot}
              onClick={() => {
                setName(pilot?.name ?? '');
                setEdit(true);
              }}
              aria-label="编辑车手昵称"
            >
              <Avatar src={pilot?.avatar} name={pilot?.name ?? ''} size={25} />
              <span>{pilot?.name ?? '连接车手…'}</span>
              <b>⌄</b>
            </button>
          </div>
        </div>
      </header>
      {error && (
        <div className="shell-error">
          <Notice text={'车手连接失败 · ' + error} />
          <button className="quiet" onClick={() => void refresh()}>
            重试
          </button>
        </div>
      )}
      <Suspense fallback={<main className="page muted" role="status">正在加载页面…</main>}><Outlet /></Suspense>
      {edit && (
        <Modal title="车手档案" eyebrow="PILOT PROFILE" close={() => setEdit(false)}>
          <form
            onSubmit={e => {
              e.preventDefault();
              void task.run(async () => {
                await updatePilot(name.trim());
                setEdit(false);
              });
            }}
          >
            <label>
              车手昵称
              <input autoFocus required maxLength={48} value={name} onChange={e => setName(e.target.value)} />
            </label>
            <Notice text={task.error} />
            <button className="primary" disabled={task.busy || !name.trim()}>
              保存昵称
            </button>
          </form>
        </Modal>
      )}
    </>
  );
}
