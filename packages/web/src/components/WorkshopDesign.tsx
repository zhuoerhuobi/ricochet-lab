import { useEffect, useRef, useState } from 'react';
import { Replay } from '@ricochet/engine';
import type { RulesDescriptorDto, TankDto } from '@ricochet/shared';
import { api, messageOf } from '../lib/api';
import { buildDesignPrompt, buildRepairPrompt, extractStrategy } from '../lib/coach';
import { usePilot } from '../lib/pilot';
import { roundResult, timeLabel } from '../lib/timeline';
import { ReplayPlayer } from './ReplayPlayer';
import { Icon, Notice, useTask } from './ui';
import { Metrics, SectionTitle, TankGroups, useCopy } from './workbench-ui';

const presets = [
  ['抢点升级', '优先沿可通行邻格抢占据点，争取升级。来弹威胁到占点时先躲避。'],
  ['反弹伏击', '在拐角寻找反弹射线，等对手进入通道后开火，避开自己的回弹。'],
  ['稳健收割', '保持安全距离，先躲避来弹，等待对手冷却或转向再反击。'],
  ['压迫追击', '沿通路逼近最近对手，封住撤退方向，保留转向和闪避空间。'],
] as const;
export function WorkshopDesign({
  tank,
  rules,
  active,
  idea,
  setIdea,
  saved,
}: {
  tank: TankDto;
  rules?: RulesDescriptorDto;
  active: boolean;
  idea: string;
  setIdea: (s: string) => void;
  saved: (s: string) => void;
}) {
  const { allTanks, refresh } = usePilot(),
    task = useTask(),
    { copy, feedback } = useCopy();
  const [reply, setReply] = useState(''),
    [source, setSource] = useState(''),
    [open, setOpen] = useState(false);
  const [opponent, setOpponent] = useState('practice-easy'),
    [note, setNote] = useState('');
  const [error, setError] = useState(''),
    [hint, setHint] = useState('');
  const [trial, setTrial] = useState<{ replay: Replay; source: string } | null>(null);
  const gutter = useRef<HTMLPreElement>(null),
    answer = useRef<HTMLTextAreaElement>(null),
    edited = useRef(false);
  useEffect(() => {
    let alive = true;
    api
      .strategy(tank.id)
      .then(s => {
        if (alive && !edited.current) setSource(s.source ?? '');
      })
      .catch(e => {
        if (alive && !edited.current) setError(messageOf(e));
      });
    return () => {
      alive = false;
    };
  }, [tank.id, tank.versionNo]);
  function change(code: string) {
    edited.current = true;
    setSource(code);
    setTrial(null);
    setError('');
    setHint('');
  }
  function readReply(value: string, showError: boolean) {
    setReply(value);
    try {
      change(extractStrategy(value));
      setHint('已提取策略，可直接试跑或展开编辑。');
    } catch (e) {
      change('');
      if (showError) setError(messageOf(e));
    }
  }
  async function paste() {
    try {
      const value = await navigator.clipboard.readText();
      if (!value.trim()) throw new Error();
      readReply(value, true);
    } catch {
      if (reply.trim()) readReply(reply, true);
      else {
        setHint('请在回答框中长按粘贴，或按 Ctrl / ⌘ + V。');
        answer.current?.focus();
      }
    }
  }
  async function run() {
    setError('');
    setHint('');
    setTrial(null);
    try {
      const code = source || extractStrategy(reply);
      const result = await api.trial(code, opponent);
      setTrial({ replay: new Replay(result.round), source: code });
    } catch (e) {
      setError(messageOf(e));
    }
  }
  const errorLine = error.match(/(?:\(|\bline\s+|\.m?js:)(\d+)(?::\d+|\b)/i)?.[1];
  const bytes = new TextEncoder().encode(source).length;
  const record = trial?.replay.record;
  return (
    <div className="stack">
      <section className="panel instrument">
        <SectionTitle code="01 / DESIGN BRIEF" title="把想法写成战术" />
        <p className="muted">
          选一个起点，或写下自己的打法。把提示词交给豆包、DeepSeek、ChatGPT 或 Claude，再把完整回答粘贴回来。
        </p>
        <div className="tabs preset-chips">
          {presets.map(([label, value]) => (
            <button key={label} aria-pressed={idea === value} onClick={() => setIdea(value)}>
              {label}
            </button>
          ))}
        </div>
        <label className="form-field">
          战术构想
          <textarea
            rows={3}
            value={idea}
            onChange={e => setIdea(e.target.value)}
            placeholder="保留一发炮弹，等对手进入岔路再反击。"
          />
        </label>
        <div>
          <button
            className="primary"
            disabled={!rules}
            onClick={() => rules && void copy(buildDesignPrompt(rules, idea))}
          >
            <Icon name="copy" size={15} />
            复制提示词给 AI
          </button>
        </div>
      </section>
      <section className="panel instrument">
        <SectionTitle
          code="02 / STRATEGY SOURCE"
          title="导入策略"
          aside={
            <button className="secondary" disabled={task.busy} onClick={() => void paste()}>
              粘贴回答
            </button>
          }
        />
        <label className="form-field">
          AI 的完整回答
          <textarea
            ref={answer}
            rows={4}
            value={reply}
            disabled={task.busy}
            onChange={e => readReply(e.target.value, !!e.target.value.trim())}
            placeholder="粘贴 Markdown 代码块或原始 JavaScript，工坊会自动提取源码。"
          />
        </label>
        <button className="editor-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? '收起代码编辑' : '展开代码编辑 / 查看当前源码'}{' '}
          <span aria-hidden="true">{open ? '−' : '＋'}</span>
        </button>
        {open && (
          <div className="editor-panel">
            <div className="card-heading">
              <code>strategy.mjs</code>
              <button
                className="quiet"
                disabled={task.busy}
                onClick={() =>
                  void task.run(async () => {
                    const data = await api.strategy(tank.id);
                    setReply('');
                    change(data.source ?? '');
                    setHint('已加载 v' + data.version.versionNo + ' 源码。');
                  })
                }
              >
                加载已装备源码
              </button>
            </div>
            <div className="code-editor">
              <pre aria-hidden="true" ref={gutter}>
                {source.split('\n').map((_, i) => (
                  <span key={i} className={Number(errorLine) === i + 1 ? 'bad-line' : ''}>
                    {i + 1}
                  </span>
                ))}
              </pre>
              <textarea
                wrap="off"
                aria-label="策略源码"
                spellCheck={false}
                disabled={task.busy}
                value={source}
                onScroll={e => {
                  if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop;
                }}
                onChange={e => {
                  setReply('');
                  change(e.target.value);
                }}
              />
            </div>
            <div className="plate-foot">
              <span>UTF-8</span>
              <code>{(bytes / 1024).toFixed(1)} / 256 KiB</code>
            </div>
          </div>
        )}
        {hint && (
          <p className="small" role="status">
            {hint}
          </p>
        )}
      </section>
      <section className="panel instrument">
        <SectionTitle code="03 / FIELD TEST" title="校验并试跑" />
        <div className="form-line">
          <label className="form-field">
            试跑对手
            <select
              value={opponent}
              disabled={task.busy}
              onChange={e => {
                setOpponent(e.target.value);
                setTrial(null);
              }}
            >
              <TankGroups tanks={allTanks.filter(t => t.isBuiltin)} />
            </select>
          </label>
          <button
            className="primary"
            disabled={task.busy || (!source.trim() && !reply.trim())}
            onClick={() => void task.run(run)}
          >
            <Icon name="target" size={16} />
            {task.busy ? '处理中…' : '校验并试跑'}
          </button>
        </div>
        {(error || task.error) && (
          <div className="error-panel">
            <strong>{errorLine ? '请检查源码第 ' + errorLine + ' 行' : '策略操作未完成'}</strong>
            <Notice text={error || task.error} />
            <button
              className="secondary"
              disabled={!rules}
              onClick={() =>
                rules && void copy(buildRepairPrompt(rules, idea, source || reply, error || task.error))
              }
            >
              复制报错给 AI 修复
            </button>
          </div>
        )}
      </section>
      {trial && record && (
        <>
          <ReplayPlayer
            key={record.digest}
            replay={trial.replay}
            compact
            active={active}
            roster={[{ name: tank.name, avatar: tank.avatar }, ...record.bots.slice(1)]}
          />
          <section className="panel instrument">
            <SectionTitle
              code="04 / EQUIP"
              title="装备通过试跑的策略"
              aside={<span className="acid-badge">校验通过</span>}
            />
            <Metrics
              entries={[
                ['本局', roundResult(record.outcome.winner, 0)],
                ['用时', timeLabel(record.ticks, record.hz)],
                ['射击', record.stats[0]!.shots],
                ['击毁', record.stats[0]!.kills],
                ['升级', record.stats[0]!.upgrades],
              ]}
            />
            <label className="form-field">
              版本备注 <small>可选</small>
              <input value={note} onChange={e => setNote(e.target.value)} placeholder="记录这次调整了什么" />
            </label>
            <div>
              <button
                className="primary"
                disabled={task.busy}
                onClick={() =>
                  void task.run(async () => {
                    const next = await api.publish(tank.id, trial.source, note.trim() || undefined);
                    await refresh();
                    saved('已装备 v' + next.version.versionNo + '，可在版本历史中查看。');
                  })
                }
              >
                <Icon name="bolt" size={17} />
                装备为新版本
              </button>
            </div>
          </section>
        </>
      )}
      {feedback}
    </div>
  );
}
