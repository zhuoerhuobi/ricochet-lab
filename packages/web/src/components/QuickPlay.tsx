import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { usePilot } from '../lib/pilot';
import { api } from '../lib/api';
import { storage } from '../lib/storage';
import { flagships } from '../lib/exhibition';
import { Icon, Modal, Notice, useTask } from './ui';

const presets = [
  ['单挑简单', 'practice-easy'],
  ['单挑中等', 'practice-medium'],
  ['单挑困难', 'practice-hard'],
  ['挑战 GPT Astra', 'gpt-astra'],
  ['挑战 GPT Sol', 'gpt-sol'],
  ['4 车旗舰混战', 'flagship'],
] as const;
export function QuickPlay({ close }: { close: () => void }) {
  const { pilot, myTanks, allTanks, selectedTank } = usePilot(),
    [role, setRole] = useState<'human' | 'bot'>('human');
  const [bot, setBot] = useState(myTanks.find(t => t.id === selectedTank?.id)?.id ?? myTanks[0]?.id ?? '');
  const [preset, choose] = useState<string>('practice-easy'),
    [custom, setCustom] = useState<string[]>([]);
  const navigate = useNavigate(),
    task = useTask();
  const tank = role === 'bot' ? bot : selectedTank?.id;
  const opponents =
    preset === 'custom'
      ? custom
      : preset === 'flagship'
        ? flagships
            .filter(t => t.id !== tank)
            .slice(0, 3)
            .map(t => t.id)
        : [preset];
  async function launch() {
    const result = await api.quickPlay({
      seatKind: role,
      pilotTankId: tank,
      pilotName: pilot?.name,
      opponentTankIds: opponents,
    });
    storage.remember(result);
    navigate('/rooms/' + result.room.id);
  }
  return (
    <Modal
      title="快速开战"
      eyebrow="QUICK PLAY"
      close={() => {
        if (!task.busy) close();
      }}
    >
      <form
        onSubmit={e => {
          e.preventDefault();
          void task.run(launch);
        }}
      >
        <fieldset>
          <legend>出战方式</legend>
          <div className="segmented">
            <button type="button" aria-pressed={role === 'human'} onClick={() => setRole('human')}>
              亲自驾驶
            </button>
            <button
              type="button"
              disabled={!myTanks.length}
              title={!myTanks.length ? '车库中尚无自定义坦克' : undefined}
              aria-pressed={role === 'bot'}
              onClick={() => setRole('bot')}
            >
              派我的坦克
            </button>
          </div>
        </fieldset>
        {role === 'bot' && (
          <label>
            出战坦克
            <select value={bot} onChange={e => setBot(e.target.value)}>
              {myTanks.map(t => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <fieldset>
          <legend>选择对手</legend>
          <div className="choice-grid">
            {presets.map(([label, id]) => (
              <button type="button" key={id} aria-pressed={id === preset} onClick={() => choose(id)}>
                {label}
              </button>
            ))}
            <button type="button" aria-pressed={preset === 'custom'} onClick={() => choose('custom')}>
              自选 1–5 辆
            </button>
          </div>
        </fieldset>
        {preset === 'custom' && (
          <div className="check-grid">
            {allTanks.map(t => (
              <label key={t.id}>
                <input
                  type="checkbox"
                  checked={custom.includes(t.id)}
                  disabled={!custom.includes(t.id) && custom.length >= 5}
                  onChange={e =>
                    setCustom(e.target.checked ? [...custom, t.id] : custom.filter(id => id !== t.id))
                  }
                />
                {t.name}
              </label>
            ))}
          </div>
        )}
        <p className="muted small">
          标准据点赛 · {opponents.length + 1} 车出战 ·{' '}
          {opponents.map(id => allTanks.find(t => t.id === id)?.name ?? id).join(' / ')}
        </p>
        <Notice text={task.error} />
        <button className="primary" disabled={!pilot || task.busy || !opponents.length}>
          <Icon name="bolt" />
          {task.busy ? '正在开战…' : '开始对战'}
          <Icon name="arrow" />
        </button>
      </form>
    </Modal>
  );
}
