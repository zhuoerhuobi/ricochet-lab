import { useEffect, useLayoutEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { TankDto } from '@ricochet/shared';
import { api } from '../lib/api';
import { useResource } from '../lib/match-data';
import { usePilot } from '../lib/pilot';
import { Icon, Notice, PageHeading, useTask } from '../components/ui';
import { dateLabel, LoadState, SectionTitle } from '../components/workbench-ui';
import {
  BackupDialog,
  ChallengePoster,
  Garage,
  TankForm,
  type GarageDialog,
} from '../components/WorkshopGarage';
import { WorkshopDesign } from '../components/WorkshopDesign';
import { WorkshopTraining } from '../components/WorkshopTraining';

function Versions({ tank, saved }: { tank: TankDto; saved: (s: string) => void }) {
  const versions = useResource(tank.id + '/' + tank.versionNo, () => api.versions(tank.id));
  const { refresh } = usePilot(),
    task = useTask();
  return (
    <section className="panel instrument">
      <SectionTitle code="REVISION REGISTER" title="版本历史" />
      <p className="muted">回滚会把目标版本的源码重新装备，保留完整的版本记录。</p>
      {versions.data ? (
        <ol className="version-list">
          {versions.data.map(v => (
            <li key={v.versionNo}>
              <strong>v{v.versionNo}</strong>
              <div>
                <b>{v.note || (v.versionNo === 1 ? '初始策略' : '战术更新')}</b>
                <small>
                  {dateLabel(v.createdAt)} · {v.size.toLocaleString()} B
                </small>
                <code title={v.sha256}>SHA-256 {v.sha256.slice(0, 12)}</code>
              </div>
              {v.versionNo === tank.versionNo ? (
                <span className="acid-badge">当前生效</span>
              ) : (
                <button
                  className="secondary"
                  disabled={task.busy}
                  aria-label={'回滚装备 v' + v.versionNo}
                  onClick={() =>
                    void task.run(async () => {
                      const next = await api.rollback(tank.id, v.versionNo);
                      await refresh();
                      saved(
                        '已恢复 v' + v.versionNo + ' 源码，新装备版本为 v' + next.version.versionNo + '。',
                      );
                    })
                  }
                >
                  回滚装备
                </button>
              )}
            </li>
          ))}
        </ol>
      ) : (
        <LoadState error={versions.error} retry={versions.reload} />
      )}
      <Notice text={task.error} />
    </section>
  );
}
const tabs = ['设计战术', '训练与复盘', '版本历史'] as const;
type Tab = (typeof tabs)[number];
export function WorkshopPage() {
  const { pilot, myTanks, selectedTank } = usePilot(),
    [params, setParams] = useSearchParams();
  const tank = myTanks.find(t => t.id === selectedTank?.id) ?? myTanks[0],
    review = params.get('review') ?? '';
  const [tab, setTab] = useState<Tab>(review ? '训练与复盘' : '设计战术'),
    [idea, setIdea] = useState('');
  const [dialog, open] = useState<GarageDialog>(''),
    [restore, setRestore] = useState(''),
    [message, saved] = useState('');
  const rules = useResource('rules', api.rules);
  useLayoutEffect(() => {
    const host = window as Window & { workshopRecovery?: string };
    const value = params.get('recover') ?? host.workshopRecovery;
    delete host.workshopRecovery;
    if (value !== undefined && value !== null) {
      setRestore(value);
      open('backup');
      if (params.has('recover')) {
        const next = new URLSearchParams(params);
        next.delete('recover');
        setParams(next, { replace: true });
      }
    }
  }, [params, setParams]);
  useEffect(() => {
    if (review) setTab('训练与复盘');
  }, [review]);
  function close() {
    open('');
    setRestore('');
  }
  return (
    <main className="page">
      <PageHeading kicker="STRATEGY WORKSHOP  /  03" title="AI 战术工坊">
        <span className="subtle-tag">QUICKJS · v2</span>
      </PageHeading>
      <div className="workshop-grid">
        <Garage tank={tank} open={open} />
        <div className="stack workbench">
          <div className="work-tabs" aria-label="工坊功能">
            {tabs.map((name, i) => (
              <button key={name} onClick={() => setTab(name)} aria-pressed={tab === name}>
                <code>0{i + 1}</code>
                {name}
              </button>
            ))}
          </div>
          {message && (
            <p className="success-line" role="status">
              {message}
            </p>
          )}
          {rules.error && <LoadState error={rules.error} retry={rules.reload} />}
          {!tank && (
            <section className="panel instrument onboarding">
              <Icon name="workshop" size={30} />
              <small className="eyebrow">FIRST LOADOUT</small>
              <h2>创建你的第一台坦克</h2>
              <p>选一套初始策略就能出发。试跑、装备和每次回滚，都会留在你的车库。</p>
              <div className="actions">
                <button className="primary" disabled={!pilot} onClick={() => open('create')}>
                  创建坦克 <Icon name="arrow" size={16} />
                </button>
                <button className="quiet" onClick={() => open('backup')}>
                  已有账号/车库？恢复档案
                </button>
              </div>
            </section>
          )}
          {tank && (
            <div hidden={tab !== '设计战术'}>
              <WorkshopDesign
                key={tank.id + '/' + tank.versionNo}
                tank={tank}
                rules={rules.data}
                active={tab === '设计战术'}
                idea={idea}
                setIdea={setIdea}
                saved={saved}
              />
            </div>
          )}
          {tab === '训练与复盘' && (tank || review) && (
            <WorkshopTraining
              key={pilot?.id}
              tank={tank}
              idea={idea}
              matchId={review}
              setMatch={id =>
                setParams(p => {
                  p.set('review', id);
                  return p;
                })
              }
            />
          )}
          {tab === '版本历史' && tank && <Versions tank={tank} saved={saved} />}
        </div>
      </div>
      {(dialog === 'create' || dialog === 'edit') && (
        <TankForm tank={dialog === 'edit' ? tank : undefined} close={close} onSaved={saved} />
      )}
      {dialog === 'share' && tank && <ChallengePoster tank={tank} close={close} />}
      {dialog === 'backup' && (
        <BackupDialog initial={restore} close={close} onRestored={() => saved('车手档案和车库已恢复。')} />
      )}
    </main>
  );
}
