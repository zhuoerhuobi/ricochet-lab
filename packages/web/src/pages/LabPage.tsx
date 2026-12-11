import { useState } from 'react';
import { Link } from 'react-router-dom';
import { DEFAULT_MODE_ID, type MatchSummaryDto, type RulesDescriptorDto } from '@ricochet/shared';
import { api, ApiClientError, type ListedMatch } from '../lib/api';
import { kindLabel, statusLabel, unfinished, useMatchList, useResource } from '../lib/match-data';
import { usePilot } from '../lib/pilot';
import { slotLabel, TANK_COLORS } from '../renderer/palette';
import { Avatar, Icon, Modal, modeName, Notice, useTask } from '../components/ui';
import {
  dateLabel,
  LoadState,
  Metrics,
  Progress,
  Chips,
  tankGroups,
  useCopy,
} from '../components/workbench-ui';

function RulesCard({ rules }: { rules: RulesDescriptorDto }) {
  const { copy, feedback } = useCopy();
  const snippets = [
    [
      '连接本部署',
      [
        'export ARENA="' + location.origin + '"',
        'export ARENA_KEY_FILE="$HOME/.config/ricochet/arena.key"',
        'curl -fsS "$ARENA/skills/ricochet-arena/scripts/arena.mjs" -o arena.mjs',
        'node arena.mjs rules',
      ].join('\n'),
    ],
    [
      '发布单文件策略',
      'node arena.mjs trial ./strategy.mjs --opponent practice-easy --seed 42017\nnode arena.mjs tank publish scout ./strategy.mjs --note "初版"',
    ],
    ['固定种子训练', 'node arena.mjs train scout practice-easy --rounds 20 --seed 42017 --wait'],
  ];
  const { hz, tickLimit, maxShots } = rules.rules,
    { captureTicks, controlChangeTick } = rules.mode.config;
  return (
    <section className="panel instrument">
      <Metrics
        entries={[
          ['物理时钟', hz + ' Hz'],
          ['时限', tickLimit + ' 帧'],
          ['基础在场弹数', maxShots],
          ['独占升级', String(captureTicks) + ' 帧'],
          ['据点转移', String(controlChangeTick) + ' 帧'],
        ]}
      />
      <p className="muted small">
        使用 Node.js 22 或更高版本。将密钥路径指向主办方签发的文件，把 scout 换为已创建且获授权的坦克 ID。
      </p>
      {snippets.map(([label, code]) => (
        <details className="cli-snippet" key={label}>
          <summary>{label}</summary>
          <pre>{code}</pre>
          <button className="secondary" onClick={() => void copy(code!)}>
            <Icon name="copy" size={13} />
            复制命令
          </button>
        </details>
      ))}
      <a className="text-link" href="/skills/ricochet-arena/SKILL.md" target="_blank" rel="noreferrer">
        阅读 SKILL.md <Icon name="diagonal" size={13} />
      </a>
      {feedback}
    </section>
  );
}
function MatchCard({
  match: m,
  remove,
  copy,
}: {
  match: ListedMatch;
  remove: () => void;
  copy: (s: string) => Promise<void>;
}) {
  return (
    <article className="match-card" aria-label={kindLabel[m.matchKind] + ' ' + m.id}>
      <div className="card-heading">
        <div className="actions">
          <strong>{kindLabel[m.matchKind]}</strong>
          <span className="subtle-tag">{modeName(m.modeId)}</span>
        </div>
        <small className={m.status === 'complete' ? 'acid-text' : 'muted'}>{statusLabel[m.status]}</small>
      </div>
      <ul className="match-seats">
        {m.bots.map((b, i) => (
          <li key={i}>
            <i className="seat-dot" style={{ background: TANK_COLORS[i] }} />
            <span>
              {slotLabel(i)} · {b.name}
            </span>
            <code title="胜 / 平 / 负">
              {m.wins[i] ?? 0}胜 {m.draws}平 {m.done - (m.wins[i] ?? 0) - m.draws}负
            </code>
          </li>
        ))}
      </ul>
      {unfinished(m) && <Progress job={m} />}
      <Notice text={m.error ?? undefined} />
      <div className="match-foot">
        <span>
          {dateLabel(m.startedAt)} · {m.count} 局
        </span>
        <button
          className="text-link"
          aria-label={'复制种子 ' + m.seed}
          onClick={() => void copy(String(m.seed))}
        >
          <Icon name="copy" size={12} />
        </button>
      </div>
      <div className="actions">
        {m.status === 'complete' && (
          <Link className="secondary" to={'/replay/' + encodeURIComponent(m.id)}>
            回放 <Icon name="arrow" size={14} />
          </Link>
        )}
        {m.owned && (
          <button
            className="icon-btn delete-match"
            aria-label="删除战报"
            disabled={unfinished(m)}
            onClick={remove}
          >
            <Icon name="close" size={15} />
          </button>
        )}
      </div>
    </article>
  );
}
export function LabPage() {
  const { pilot, allTanks } = usePilot(),
    modes = useResource('modes', api.modes);
  const [mode, setMode] = useState<string>(DEFAULT_MODE_ID),
    rules = useResource(mode, () => api.rules(mode));
  const [seats, setSeats] = useState<string[]>([]),
    [rounds, setRounds] = useState('50'),
    [seed, setSeed] = useState('');
  const [kind, setKind] = useState<'' | MatchSummaryDto['matchKind']>(''),
    [deleting, setDeleting] = useState<ListedMatch | null>(null);
  const [tab, setTab] = useState('setup'),
    [manual, setManual] = useState(false);
  const launch = useTask(),
    deletion = useTask(),
    { copy, feedback } = useCopy();
  const history = useMatchList(pilot?.id),
    data = history.rows.filter((m) => !kind || m.matchKind === kind);
  const bounds = modes.data?.find((m) => m.id === mode)?.playerRange ?? { min: 2, max: 6 };
  const okRounds = /^\d+$/.test(rounds) && +rounds >= 1 && +rounds <= 1000;
  const okSeed = !seed || (/^\d+$/.test(seed) && +seed <= 0xffffffff);
  return (
    <main className="page">
      <header className="secondary-head">
        <h1>实验室</h1>
        <i className={'sync-dot ' + history.link} title={history.link === 'online' ? '实时同步' : '连接中'} />
        <button className="secondary" onClick={() => setManual(true)}>
          CLI / 规则
        </button>
      </header>
      <div className="lab-tabs">
        <Chips
          choices={[
            ['setup', '批量评测'],
            ['history', '战报记录'],
          ]}
          value={tab}
          choose={setTab}
        />
      </div>
      <div className="lab-grid" data-tab={tab}>
        <div className="stack">
          <section className="panel instrument">
            <header className="secondary-head">
              <h2>批量评测</h2>
              <small>
                {seats.length} / {bounds.max} 席
              </small>
            </header>
            <div className="selection-board">
              {tankGroups(allTanks).map(([label, tanks]) => (
                <div key={label}>
                  <h3>{label}</h3>
                  {tanks.length ? (
                    <div className="tank-grid">
                      {tanks.map((t) => (
                        <button
                          key={t.id}
                          disabled={seats.length >= bounds.max}
                          aria-label={'添加 ' + t.name}
                          onClick={() => setSeats((s) => (s.length < bounds.max ? [...s, t.id] : s))}
                        >
                          <Avatar src={t.avatar} name={t.name} size={24} />
                          <span>{t.name}</span>
                          <b>＋</b>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <small className="muted">暂无坦克</small>
                  )}
                </div>
              ))}
            </div>
            <div className="lineup">
              <div className="actions">
                {seats.map((id, i) => (
                  <button
                    key={i}
                    className="seat-chip"
                    aria-label={'移除座次 ' + slotLabel(i)}
                    onClick={() => setSeats((s) => s.filter((_, n) => n !== i))}
                  >
                    <i style={{ background: TANK_COLORS[i] }}>{slotLabel(i)}</i>
                    {allTanks.find((t) => t.id === id)?.name ?? id} ×
                  </button>
                ))}
                {!seats.length && <span className="muted small">选择 2–6 辆坦克</span>}
              </div>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void launch.run(async () => {
                  await api.training({
                    tanks: seats,
                    rounds: +rounds,
                    modeId: mode,
                    seed: seed ? +seed : undefined,
                  });
                  setTab('history');
                  setKind('training');
                  history.reload();
                });
              }}
            >
              <div className="lab-fields">
                <label>
                  比赛模式
                  <select value={mode} onChange={(e) => setMode(e.target.value)}>
                    {modes.data?.map((m) => (
                      <option value={m.id} key={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  评测局数
                  <input
                    required
                    type="number"
                    min="1"
                    max="1000"
                    step="1"
                    value={rounds}
                    onChange={(e) => setRounds(e.target.value)}
                  />
                </label>
                <details>
                  <summary>地图种子（选填）</summary>
                  <label>
                    <input
                      type="text"
                      inputMode="numeric"
                      aria-label="地图种子"
                      placeholder="留空为随机"
                      value={seed}
                      onChange={(e) => setSeed(e.target.value)}
                    />
                  </label>
                </details>
              </div>
              <div className="actions">
                <small className="muted">局数预设</small>
                {[10, 50, 200].map((n) => (
                  <button
                    type="button"
                    key={n}
                    className="round-chip"
                    aria-pressed={rounds === String(n)}
                    onClick={() => setRounds(String(n))}
                  >
                    {n}
                  </button>
                ))}
              </div>
              {!okSeed && <Notice text="种子须为 0–4294967295 的整数。" />}
              <div className="actions">
                <button
                  className="primary"
                  disabled={
                    !pilot ||
                    !modes.data ||
                    launch.busy ||
                    seats.length < bounds.min ||
                    seats.length > bounds.max ||
                    !okRounds ||
                    !okSeed
                  }
                >
                  <Icon name="lab" size={16} />
                  {launch.busy ? '正在提交…' : '开始评测'}
                </button>
              </div>
              <Notice text={launch.error || modes.error} />
            </form>
          </section>
        </div>
        <section className="panel instrument lab-history" id="match-history">
          <h2>战报记录</h2>
          <div className="tabs preset-chips">
            {(['', 'training', 'room', 'quick'] as const).map((k) => (
              <button key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>
                {{ training: '训练', room: '联机', quick: '快速', '': '全部' }[k]}
              </button>
            ))}
          </div>
          {(!history.ready || history.error) && <LoadState error={history.error} retry={history.reload} />}
          {history.ready && !data.length && (
            <div className="empty-ledger">
              <Icon name="flag" />
              <h3>暂无这类战报</h3>
            </div>
          )}
          {data.map((m) => (
            <MatchCard key={m.id} match={m} remove={() => setDeleting(m)} copy={copy} />
          ))}
        </section>
      </div>
      {manual && (
        <Modal title="CLI / 规则" close={() => setManual(false)}>
          {rules.data ? (
            <RulesCard rules={rules.data} />
          ) : (
            <LoadState error={rules.error} retry={rules.reload} />
          )}
        </Modal>
      )}
      {deleting && (
        <Modal
          title="删除这份战报？"
          close={() => {
            if (!deletion.busy) setDeleting(null);
          }}
        >
          <p className="muted">
            将同时删除这 {deleting.count} 局的回放，并从战绩榜移除对应统计。此操作无法撤销。
          </p>
          <Notice text={deletion.error} />
          <div className="actions">
            <button
              className="secondary"
              disabled={deletion.busy}
              onClick={() =>
                void deletion.run(async () => {
                  try {
                    await api.deleteMatch(deleting.id);
                    setDeleting(null);
                    history.reload();
                  } catch (e) {
                    if (e instanceof ApiClientError && [403, 409].includes(e.status))
                      throw new Error(
                        e.status === 403
                          ? '只有创建本场比赛的车手可以删除。'
                          : '比赛仍在进行，完赛后才能删除。',
                      );
                    throw e;
                  }
                })
              }
            >
              确认删除
            </button>
            <button className="quiet" disabled={deletion.busy} onClick={() => setDeleting(null)}>
              取消
            </button>
          </div>
        </Modal>
      )}
      {feedback}
    </main>
  );
}
