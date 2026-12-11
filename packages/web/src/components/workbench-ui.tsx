import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { MatchSummaryDto, TankDto } from '@ricochet/shared';
import { copyText, posterPng, qrPoster } from '../lib/qr';
import { statusLabel } from '../lib/match-data';
import { Icon, Modal, Notice, useTask } from './ui';

export function SectionTitle({ code, title, aside }: { code: string; title: string; aside?: ReactNode }) {
  return (
    <header className="instrument-title">
      <div>
        <small className="eyebrow">{code}</small>
        <h2>{title}</h2>
      </div>
      {aside}
    </header>
  );
}
export function LoadState({ error, retry }: { error?: string; retry?: () => void }) {
  return error ? (
    <div className="actions">
      <Notice text={error} />
      {retry && (
        <button className="secondary" onClick={retry}>
          重试
        </button>
      )}
    </div>
  ) : (
    <p className="muted small" role="status">
      正在读取数据…
    </p>
  );
}
export function useCopy() {
  const [manual, setManual] = useState(''),
    [message, setMessage] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (manual) {
      ref.current?.focus();
      ref.current?.select();
    }
  }, [manual]);
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(''), 2200);
    return () => clearTimeout(timer);
  }, [message]);
  async function copy(value: string) {
    if (await copyText(value)) setMessage('已复制到剪贴板');
    else {
      setMessage('');
      setManual(value);
    }
  }
  const feedback = (
    <>
      {message && (
        <div className="copy-toast" role="status">
          {message}
        </div>
      )}
      {manual && (
        <Modal eyebrow="CLIPBOARD" title="手动复制" close={() => setManual('')}>
          <p className="muted">浏览器未开放剪贴板。内容已选中，可长按复制或按 Ctrl / ⌘ + C。</p>
          <textarea
            ref={ref}
            className="source-input"
            aria-label="待复制内容"
            readOnly
            value={manual}
            rows={7}
            onFocus={e => e.target.select()}
          />
          <button className="secondary" onClick={() => setManual('')}>
            完成
          </button>
        </Modal>
      )}
    </>
  );
  return { copy, feedback };
}
export function Poster({
  url,
  title,
  privateCard = false,
}: {
  url: string;
  title: string;
  privateCard?: boolean;
}) {
  const card = useMemo(() => qrPoster(url, title, privateCard), [url, title, privateCard]);
  const { copy, feedback } = useCopy(),
    task = useTask();
  const name = privateCard ? 'pilot-recovery' : 'friend-challenge';
  return (
    <div className="poster-tools">
      <img className="qr-poster" src={card.dataUrl} alt={privateCard ? '私人恢复二维码' : '好友挑战二维码'} />
      <input
        aria-label={privateCard ? '私人恢复链接' : '挑战链接'}
        readOnly
        value={url}
        onFocus={e => e.target.select()}
      />
      <div className="actions">
        <button className="secondary" onClick={() => void copy(url)}>
          <Icon name="copy" size={14} />
          复制链接
        </button>
        <a className="quiet" href={card.dataUrl} download={name + '.svg'}>
          下载 SVG
        </a>
        <button
          className="quiet"
          disabled={task.busy}
          onClick={() =>
            void task.run(async () => {
              const href = URL.createObjectURL(await posterPng(card.dataUrl));
              const a = document.createElement('a');
              a.href = href;
              a.download = name + '.png';
              a.click();
              window.setTimeout(() => URL.revokeObjectURL(href), 1000);
            })
          }
        >
          下载 PNG
        </button>
      </div>
      <Notice text={task.error} />
      {feedback}
    </div>
  );
}
export const difficultyNames = { easy: '简单', medium: '中等', hard: '困难' } as const;
export function TankGroups({ tanks }: { tanks: TankDto[] }) {
  return (
    <>
      {tankGroups(tanks).map(
        ([name, group]) =>
          group.length > 0 && (
            <optgroup key={name} label={name}>
              {group.map(t => (
                <option value={t.id} key={t.id}>
                  {t.name}
                </option>
              ))}
            </optgroup>
          ),
      )}
    </>
  );
}
export function tankGroups(tanks: TankDto[]): [string, TankDto[]][] {
  return [
    ['旗舰模型', tanks.filter(t => t.isBuiltin && !t.difficulty)],
    ['内置陪练', tanks.filter(t => t.isBuiltin && t.difficulty)],
    ['我的与社区坦克', tanks.filter(t => !t.isBuiltin)],
  ];
}
export function Progress({ job }: { job: MatchSummaryDto }) {
  return (
    <div className="job-progress">
      <span>{statusLabel[job.status]}</span>
      <progress aria-label="对局进度" value={job.done} max={job.count} />
      <code>
        {job.done} / {job.count}
      </code>
    </div>
  );
}
export function Metrics({ entries }: { entries: [string, ReactNode][] }) {
  return (
    <dl className="metrics">
      {entries.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
export const dateLabel = (date: string) => new Date(date).toLocaleString('zh-CN', { hour12: false });
