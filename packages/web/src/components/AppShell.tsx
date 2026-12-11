import { Suspense, useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { audio } from '../audio/sound';
import { usePilot } from '../lib/pilot';
import { usePreference } from '../lib/hooks';
import { storage } from '../lib/storage';
import { Avatar, Icon, Modal, Notice, useTask } from './ui';

function GameNav({ mobile = false }: { mobile?: boolean }) {
  return (
    <nav className={mobile ? 'thumb-nav' : 'top-nav'} aria-label="主导航">
      {(
        [
          ['/', 'home', '大厅'],
          ['/rooms', 'gamepad', '联机'],
          ['/workshop', 'code', '造 AI'],
          ['/ranked', 'ranked', '排行'],
        ] as const
      ).map(([url, icon, label]) => (
        <NavLink key={url} end={url === '/'} to={url}>
          <Icon name={icon} size={20} />
          {label}
        </NavLink>
      ))}
    </nav>
  );
}

export function AppShell() {
  const lobby = useLocation().pathname === '/';
  const { pilot, updatePilot, error, refresh } = usePilot(),
    muted = usePreference('audioMuted');
  const [edit, setEdit] = useState(false),
    [name, setName] = useState(''),
    task = useTask();
  useEffect(() => audio.attach(), []);
  return (
    <>
      <header className={'mast' + (lobby ? ' floating' : '')}>
        <div className="mast-inner">
          <Link className="wordmark" to="/" aria-label="折线竞技场大厅">
            <span className="mark">↯</span> 折线<span className="brand-tail">竞技场</span>
          </Link>
          <GameNav />
          <div className="mast-tools">
            <NavLink to="/lab" className="lab-link" aria-label="实验室">
              <Icon name="lab" />
              <span>实验</span>
            </NavLink>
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
      <GameNav mobile />
      {error && (
        <div className="shell-error">
          <Notice text={'车手连接失败 · ' + error} />
          <button className="quiet" onClick={() => void refresh()}>
            重试
          </button>
        </div>
      )}
      <Suspense
        fallback={
          <main className="page muted" role="status">
            正在加载页面…
          </main>
        }
      >
        <Outlet />
      </Suspense>
      {edit && (
        <Modal title="车手档案" close={() => setEdit(false)}>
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
