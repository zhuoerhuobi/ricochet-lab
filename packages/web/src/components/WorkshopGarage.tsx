import { useState } from 'react';
import type { TankDto } from '@ricochet/shared';
import { api } from '../lib/api';
import { usePilot } from '../lib/pilot';
import { challengeUrl, recoveryToken, recoveryUrl } from '../lib/qr';
import { Avatar, Icon, Modal, Notice, useTask } from './ui';
import { Poster } from './workbench-ui';

export type GarageDialog = '' | 'garage' | 'versions' | 'training' | 'share' | 'backup';
export function Garage({
  tank,
  open,
  fresh,
  busy,
}: {
  tank?: TankDto;
  open: (m: GarageDialog) => void;
  busy: boolean;
  fresh: () => void;
}) {
  const { myTanks } = usePilot();
  return (
    <header className="garage-strip">
      {myTanks.length ? (
        <button disabled={busy} className="tank-switch" onClick={() => open('garage')}>
          {tank && <Avatar src={tank.avatar} name={tank.name} size={24} />}
          <strong>{tank?.name ?? '新坦克草案'}</strong>
          {tank && <small>v{tank.versionNo}</small>} ⌄
        </button>
      ) : (
        <b className="draft-badge">新坦克草案</b>
      )}
      {!!myTanks.length && (
        <button disabled={busy} className="icon-btn" aria-label="新造一辆" onClick={fresh}>
          <Icon name="plus" />
        </button>
      )}
      <nav>
        {(
          [
            ['training', 'target', '训练'],
            ['versions', 'history', '版本'],
            ['share', 'share', '挑战码'],
            ['backup', 'lock', '备份'],
          ] as const
        )
          .filter(([id]) => tank || (id !== 'share' && id !== 'versions'))
          .map(([id, icon, label]) => (
            <button disabled={busy} key={id} aria-label={label} title={label} onClick={() => open(id)}>
              <Icon name={icon} />
              <span>{label}</span>
            </button>
          ))}
      </nav>
    </header>
  );
}
export function TankSwitcher({
  tank,
  switched,
  fresh,
  close,
}: {
  tank?: TankDto;
  switched: () => void;
  fresh: () => void;
  close: () => void;
}) {
  const { myTanks, selectTank, refresh } = usePilot(),
    task = useTask();
  const [editing, edit] = useState(''),
    [name, setName] = useState(''),
    [avatar, setAvatar] = useState<File>();
  return (
    <Modal title="我的车库" close={close}>
      <div className="stack">
        {myTanks.map((t) => (
          <div key={t.id}>
            <div className="garage-row">
              <button
                disabled={task.busy}
                onClick={() =>
                  void task.run(async () => {
                    await selectTank(t.id);
                    switched();
                  })
                }
              >
                <Avatar src={t.avatar} name={t.name} />
                <b>{t.name}</b>
                <small>v{t.versionNo}</small>
                {t.id === tank?.id && ' ✓'}
              </button>
              <button
                className="quiet"
                onClick={() => {
                  edit(t.id);
                  setName(t.name);
                  setAvatar(undefined);
                }}
              >
                编辑
              </button>
            </div>
            {editing === t.id && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void task.run(async () => {
                    if (
                      avatar &&
                      (avatar.size > 2 * 1024 * 1024 ||
                        !['image/png', 'image/jpeg', 'image/webp'].includes(avatar.type))
                    )
                      throw new Error('请选择 2 MiB 以内的 PNG、JPEG 或 WebP');
                    if (name.trim() !== t.name) await api.renameTank(t.id, name.trim());
                    try {
                      if (avatar) await api.tankAvatar(t.id, avatar);
                    } finally {
                      await refresh();
                    }
                    edit('');
                  });
                }}
              >
                <input
                  aria-label="坦克名称"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
                <input
                  aria-label="更换头像"
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => setAvatar(e.target.files?.[0])}
                />
                <button className="secondary" disabled={!name.trim() || task.busy}>
                  保存
                </button>
              </form>
            )}
          </div>
        ))}
        <button className="primary" onClick={fresh}>
          ＋ 新造一辆
        </button>
        <Notice text={task.error} />
      </div>
    </Modal>
  );
}
export function BackupDialog({
  initial,
  close,
  onRestored,
}: {
  initial: string;
  close: () => void;
  onRestored: () => void;
}) {
  const { pilot, recoverProfile } = usePilot(),
    task = useTask();
  const [value, setValue] = useState(initial),
    [url, setUrl] = useState('');
  return (
    <Modal
      title={initial ? '恢复车手档案' : '换机备份 / 恢复'}
      close={() => {
        if (!task.busy) close();
      }}
    >
      <div className="stack">
        <p className="muted">恢复码可接管车库，请私下保管。</p>
        {!initial &&
          (url ? (
            <Poster privateCard url={url} title={pilot?.name ?? '车手档案'} />
          ) : (
            <button
              className="secondary"
              disabled={!pilot || task.busy}
              onClick={() =>
                void task.run(async () =>
                  setUrl(recoveryUrl(location.origin, (await api.recovery()).recoveryToken)),
                )
              }
            >
              生成私人备份名片
            </button>
          ))}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void task.run(async () => {
              await recoverProfile(recoveryToken(value));
              setValue('');
              setUrl('');
              onRestored();
              close();
            });
          }}
        >
          <label>
            恢复链接或恢复码
            <input
              type="password"
              autoComplete="off"
              value={value}
              placeholder="粘贴私人恢复链接或恢复码"
              onChange={(e) => setValue(e.target.value)}
            />
          </label>
          <button className="primary" disabled={!value.trim() || task.busy}>
            {task.busy ? '正在处理…' : '恢复档案'}
          </button>
        </form>
        <Notice text={task.error} />
      </div>
    </Modal>
  );
}
export function ChallengePoster({ tank, close }: { tank: TankDto; close: () => void }) {
  return (
    <Modal title="分享挑战名片" close={close}>
      <Poster title={tank.name} url={challengeUrl(location.origin, tank.id)} />
    </Modal>
  );
}
