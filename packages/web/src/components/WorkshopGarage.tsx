import { useState } from 'react';
import type { CreateTank, TankDto } from '@ricochet/shared';
import { api, messageOf } from '../lib/api';
import { usePilot } from '../lib/pilot';
import { challengeUrl, recoveryToken, recoveryUrl } from '../lib/qr';
import { TankPreviewCanvas } from '../renderer/TankPreviewCanvas';
import { Avatar, Icon, Modal, Notice, useTask } from './ui';
import { difficultyNames, Poster, SectionTitle } from './workbench-ui';

export type GarageDialog = '' | 'create' | 'edit' | 'share' | 'backup';
export function Garage({ tank, open }: { tank?: TankDto; open: (m: GarageDialog) => void }) {
  const { pilot, myTanks, selectTank } = usePilot(),
    task = useTask();
  return (
    <aside className="panel garage instrument">
      <SectionTitle
        code="PILOT GARAGE"
        title="我的车库"
        aside={<code>{String(myTanks.length).padStart(2, '0')} 辆</code>}
      />
      <div className="garage-blueprint blueprint">
        <span className="draft-cross">+</span>
        <TankPreviewCanvas
          color={Math.max(
            0,
            myTanks.findIndex(t => t.id === tank?.id),
          )}
          label={tank?.name ?? '车库坦克示意'}
        />
        <code>TOP VIEW / {tank ? 'ACTIVE' : 'STANDBY'}</code>
      </div>
      {tank ? (
        <>
          <div className="garage-name">
            <Avatar src={tank.avatar} name={tank.name} size={36} />
            <div>
              <h3>{tank.name}</h3>
              <span className="strategy-tag" title={tank.strategySha256 ?? ''}>
                v{tank.versionNo} · SHA {tank.strategySha256?.slice(0, 10)}
              </span>
            </div>
          </div>
          <label className="form-field">
            切换车库坦克
            <select
              value={tank.id}
              disabled={task.busy}
              onChange={e => void task.run(() => selectTank(e.target.value))}
            >
              {myTanks.map(t => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
          <div className="actions">
            <button className="secondary" onClick={() => open('edit')}>
              编辑名称 / 头像
            </button>
            <button className="quiet" onClick={() => open('create')}>
              ＋ 新建坦克
            </button>
          </div>
          <button className="garage-action" onClick={() => open('share')}>
            <Icon name="target" />
            分享挑战名片 <span aria-hidden="true">↗</span>
          </button>
        </>
      ) : (
        <>
          <p className="muted">{pilot ? '车库中尚无自定义坦克。' : '正在读取车库…'}</p>
          <button className="secondary" disabled={!pilot} onClick={() => open('create')}>
            ＋ 新建坦克
          </button>
        </>
      )}
      <button className="garage-action" onClick={() => open('backup')}>
        <Icon name="lock" />
        换机备份 / 恢复 <span aria-hidden="true">↗</span>
      </button>
      <Notice text={task.error} />
      <div className="pilot-line">
        <Avatar src={pilot?.avatar} name={pilot?.name ?? ''} size={23} />
        {pilot?.name}
      </div>
    </aside>
  );
}
export function TankForm({
  tank,
  close,
  onSaved,
}: {
  tank?: TankDto;
  close: () => void;
  onSaved: (msg: string) => void;
}) {
  const { refresh, selectTank } = usePilot(),
    task = useTask();
  const [name, setName] = useState(tank?.name ?? ''),
    [difficulty, setDifficulty] = useState<CreateTank['difficulty']>('easy');
  const [avatar, setAvatar] = useState<File | null>(null);
  async function save() {
    if (
      avatar &&
      (avatar.size > 2 * 1024 * 1024 || !['image/png', 'image/webp', 'image/jpeg'].includes(avatar.type))
    ) {
      throw new Error('请选择 2 MiB 以内的 PNG、JPEG 或 WebP 图片。');
    }
    const t = tank
      ? name.trim() !== tank.name
        ? await api.renameTank(tank.id, name.trim())
        : tank
      : (await api.createTank({ name: name.trim(), difficulty })).tank;
    if (!tank) await selectTank(t.id);
    let notice = tank ? '已更新坦克档案。' : '坦克已入库，初始策略已装备。';
    if (avatar)
      try {
        await api.tankAvatar(t.id, avatar);
      } catch (e) {
        notice += ' 头像未保存，可在编辑中重试。' + messageOf(e);
      }
    await refresh();
    onSaved(notice);
    close();
  }
  return (
    <Modal
      eyebrow="TANK REGISTRY"
      title={tank ? '编辑坦克档案' : '新建坦克'}
      close={() => {
        if (!task.busy) close();
      }}
    >
      <form
        onSubmit={e => {
          e.preventDefault();
          void task.run(save);
        }}
      >
        <label>
          坦克名称
          <input
            required
            autoFocus
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder="为你的坦克命名"
          />
        </label>
        {!tank && (
          <label>
            初始策略
            <select
              value={difficulty}
              onChange={e => setDifficulty(e.target.value as CreateTank['difficulty'])}
            >
              {Object.entries(difficultyNames).map(([id, text]) => (
                <option value={id} key={id}>
                  {text}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          坦克头像 <small>可选 · PNG / JPEG / WebP · 2 MiB</small>
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={e => setAvatar(e.target.files?.[0] ?? null)}
          />
        </label>
        <Notice text={task.error} />
        <button className="primary" disabled={task.busy || !name.trim()}>
          {task.busy ? '正在保存…' : tank ? '保存档案' : '创建坦克'}
        </button>
      </form>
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
      eyebrow="PRIVATE RECOVERY"
      close={() => {
        if (!task.busy) close();
      }}
    >
      <div className="stack">
        <p className="muted">恢复后将切换到备份的车手与车库。持有恢复码的人都能使用该档案，请私下保管。</p>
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
          onSubmit={e => {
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
              onChange={e => setValue(e.target.value)}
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
    <Modal title="分享挑战名片" eyebrow="FRIEND CHALLENGE" close={close}>
      <Poster title={tank.name} url={challengeUrl(location.origin, tank.id)} />
    </Modal>
  );
}
