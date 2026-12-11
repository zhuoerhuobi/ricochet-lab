import { useEffect, useRef, useState } from 'react';
import { Replay } from '@ricochet/engine';
import type { RulesDescriptorDto, TankDto } from '@ricochet/shared';
import { api, messageOf } from '../lib/api';
import { buildDesignPrompt, buildRepairPrompt, extractStrategy } from '../lib/coach';
import { usePilot } from '../lib/pilot';
import { roundResult } from '../lib/timeline';
import { QuickPlay } from './QuickPlay';
import { ReplayPlayer } from './ReplayPlayer';
import { Icon, Modal, Notice, useTask } from './ui';
import { Chips, opponents, useCopy } from './workbench-ui';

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
  step,
  setStep,
  setIdea,
  onEquipped,
  setBusy,
}: {
  tank?: TankDto;
  rules?: RulesDescriptorDto;
  active: boolean;
  step: number;
  setStep: (step: number) => void;
  setIdea: (s: string) => void;
  onEquipped: () => void;
  setBusy: (busy: boolean) => void;
}) {
  const { pilot, refresh, selectTank } = usePilot(),
    task = useTask(),
    { copy, feedback } = useCopy();
  const [preset, setPreset] = useState(0),
    [custom, setCustom] = useState('');
  const idea = [presets[preset]![1], custom.trim()].filter(Boolean).join(' ');
  useEffect(() => setIdea(idea), [setIdea, idea]);
  const [reply, setReply] = useState(''),
    [source, setSource] = useState('');
  const [opponent, setOpponent] = useState('practice-easy'),
    [error, setError] = useState('');
  const [editor, setEditor] = useState(false),
    [quick, setQuick] = useState(false);
  const [name, setName] = useState('折线一号'),
    [equipped, setEquipped] = useState(false);
  const [trial, setTrial] = useState<{ replay: Replay; source: string; opponent: string }>();
  const created = useRef(''),
    answer = useRef<HTMLTextAreaElement>(null),
    gutter = useRef<HTMLPreElement>(null);
  const [running, setRunning] = useState(false);
  const busy = task.busy;
  useEffect(() => setBusy(busy), [busy, setBusy]);
  const published = useRef<{ id: string; source: string } | null>(null);
  const record = trial?.replay.record,
    line = error.match(/(?:\(|\bline\s+|\.m?js:)(\d+)/i)?.[1];
  async function run(code: string, rival = opponent) {
    setRunning(true);
    setOpponent(rival);
    published.current = null;
    setError('');
    setEditor(false);
    setEquipped(false);
    try {
      const { round } = await api.trial(code, rival);
      setTrial({ replay: new Replay(round), source: code, opponent: rival });
      setStep(3);
    } catch (e) {
      setError(messageOf(e));
      setTrial(undefined);
      setStep(2);
    } finally {
      setRunning(false);
    }
  }
  function read(value: string) {
    setReply(value);
    setError('');
    setSource('');
    setTrial(undefined);
    if (!value.trim()) return;
    try {
      const code = extractStrategy(value);
      setSource(code);
      void task.run(() => run(code));
    } catch (e) {
      setError(messageOf(e));
    }
  }
  function loadEquipped(test: boolean) {
    if (tank)
      void task.run(async () => {
        const { source: code } = await api.strategy(tank.id);
        if (!code) throw new Error('当前版本缺少源码');
        setSource(code);
        setReply('');
        setError('');
        if (test) await run(code);
        else setTrial(undefined);
      });
  }
  function chooseStep(n: number) {
    if (n === 3 && !trial) loadEquipped(true);
    else setStep(n);
  }
  const result = record && roundResult(record.outcome.winner, 0);
  return (
    <>
      <nav className="forge-steps" aria-label="造 AI 步骤">
        {['选打法', '贴代码', '看实战'].map((label, i) => (
          <button
            key={label}
            aria-current={step === i + 1 ? 'step' : undefined}
            disabled={busy || (i === 2 && !trial && !tank)}
            onClick={() => chooseStep(i + 1)}
          >
            <b>{step > i + 1 ? '✓' : i + 1}</b>
            {label}
          </button>
        ))}
      </nav>
      {step === 1 && (
        <section className="forge-pane">
          <div className="brief-body">
            <h1>选个打法</h1>
            <div className="tactics">
              {presets.map(([title], i) => (
                <button key={title} aria-pressed={preset === i} onClick={() => setPreset(i)}>
                  <Icon name={(['flag', 'bolt', 'shield', 'sword'] as const)[i]!} size={32} />
                  <strong>{title}</strong>
                  <small>{['先占先强', '拐角阴人', '走位反杀', '贴脸压制'][i]}</small>
                </button>
              ))}
            </div>
            <input
              aria-label="补充打法"
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              placeholder="补充一句话打法（选填，例如：残弹先躲避）"
            />
          </div>
          <button
            className="primary forge-cta"
            disabled={!rules}
            onClick={() =>
              rules &&
              void copy(buildDesignPrompt(rules, idea), '已复制！发给豆包后，把回复复制回来', () =>
                setStep(2),
              )
            }
          >
            <Icon name="copy" />
            复制指令给豆包 / AI
          </button>
        </section>
      )}
      {step === 2 && (
        <section className="forge-pane">
          <div className="paste-body">
            <Icon name="code" size={38} />
            <h1>贴入 AI 的回复</h1>
            <button
              className="primary forge-cta"
              disabled={busy}
              onClick={async () => {
                try {
                  const value = await navigator.clipboard.readText();
                  if (value.trim()) {
                    read(value);
                    return;
                  }
                } catch {
                  /* Manual paste is available below. */
                }
                answer.current?.focus();
              }}
            >
              <Icon name="copy" />
              一键粘贴并试跑
            </button>
            <textarea
              ref={answer}
              rows={3}
              disabled={busy}
              aria-label="AI 完整回复"
              placeholder="或长按此处粘贴 AI 完整回复，贴入即自动试跑"
              value={reply}
              onChange={(e) => read(e.target.value)}
            />
            <Chips
              choices={opponents.map(
                ([id, label]) => [id, id === 'gpt-astra' ? 'GPT Astra' : label] as const,
              )}
              value={opponent}
              choose={setOpponent}
              disabled={busy}
            />
            {running && <small role="status">沙盒试跑中…</small>}
            {source && (trial?.source !== source || trial.opponent !== opponent) && !running && (
              <button className="secondary" disabled={busy} onClick={() => void task.run(() => run(source))}>
                试跑
              </button>
            )}
            {error && (
              <>
                <p className="trial-error" title={error} role="alert">
                  {line && '第 ' + line + ' 行有误 · '}
                  {error}
                </p>
                <button
                  className="secondary"
                  disabled={!rules}
                  onClick={() =>
                    rules &&
                    void copy(
                      buildRepairPrompt(rules, idea, source || reply, error),
                      '已复制报错，发给 AI 后贴回来',
                    )
                  }
                >
                  复制报错让 AI 修
                </button>
              </>
            )}
          </div>
          <div className="forge-utils">
            <button onClick={() => setEditor(true)} disabled={busy}>
              <Icon name="code" />
              查看 / 改源码
            </button>
            {tank && (
              <button disabled={busy} onClick={() => loadEquipped(true)}>
                直接试跑当前 v{tank.versionNo}
              </button>
            )}
          </div>
        </section>
      )}
      {running && step !== 2 && (
        <div className="copy-toast" role="status">
          沙盒试跑中…
        </div>
      )}
      {step === 3 && trial && record && (
        <section className="forge-stage">
          <Chips
            choices={opponents}
            value={trial.opponent}
            disabled={busy}
            choose={(id) => void task.run(() => run(trial.source, id))}
          />
          <ReplayPlayer
            key={record.digest + trial.opponent}
            replay={trial.replay}
            compact
            active={active && !quick}
            roster={[{ name: tank?.name ?? name, avatar: tank?.avatar ?? null }, ...record.bots.slice(1)]}
          />
          <div className="result-strip">
            <b data-result={result}>{result}</b>
            <span>{(record.ticks / record.hz).toFixed(1)}s</span>
            <span>击毁 {record.stats[0]!.kills}</span>
            <span>升级 {record.stats[0]!.upgrades}</span>
          </div>
          <div className="equip-bar">
            {!tank && (
              <input
                aria-label="坦克名称"
                value={name}
                placeholder="给坦克起个名"
                onChange={(e) => setName(e.target.value)}
              />
            )}
            {tank && (
              <button className="secondary" onClick={() => setStep(1)}>
                让 AI 再优化
              </button>
            )}
            {equipped ? (
              <button className="primary" onClick={() => setQuick(true)}>
                去打一局 →
              </button>
            ) : (
              <button
                className="primary"
                disabled={!pilot || busy}
                onClick={() =>
                  void task.run(async () => {
                    if (!tank && !created.current)
                      created.current = (
                        await api.createTank({ name: name.trim() || '折线一号', difficulty: 'easy' })
                      ).tank.id;
                    const id = tank?.id ?? created.current;
                    if (published.current?.id !== id || published.current.source !== trial.source) {
                      await api.publish(id, trial.source);
                      published.current = { id, source: trial.source };
                    }
                    await selectTank(id);
                    await refresh();
                    setEquipped(true);
                    onEquipped();
                  })
                }
              >
                <Icon name="bolt" />
                {tank ? '装备上阵' : '命名并上阵'}
              </button>
            )}
          </div>
        </section>
      )}
      {editor && (
        <Modal title="策略源码" close={() => setEditor(false)}>
          <div className="stack">
            {tank && (
              <button className="quiet" disabled={busy} onClick={() => loadEquipped(false)}>
                加载已装备源码
              </button>
            )}
            <div className="code-editor">
              <pre ref={gutter} aria-hidden="true">
                {source.split('\n').map((_, i) => (
                  <span key={i} className={Number(line) === i + 1 ? 'bad-line' : ''}>
                    {i + 1}
                  </span>
                ))}
              </pre>
              <textarea
                aria-label="策略源码"
                disabled={busy}
                wrap="off"
                spellCheck={false}
                value={source}
                onScroll={(e) => {
                  if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop;
                }}
                onChange={(e) => {
                  setSource(e.target.value);
                  setReply('');
                  setTrial(undefined);
                  setError('');
                }}
              />
            </div>
            <button
              className="primary"
              disabled={!source.trim() || busy}
              onClick={() => void task.run(() => run(source))}
            >
              试跑源码
            </button>
          </div>
        </Modal>
      )}
      {task.error && <Notice text={task.error} />}
      {quick && <QuickPlay close={() => setQuick(false)} />}
      {feedback}
    </>
  );
}
