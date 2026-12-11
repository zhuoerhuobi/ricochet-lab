import { useEffect, useLayoutEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { TankDto } from '@ricochet/shared';
import { api } from '../lib/api';
import { useResource } from '../lib/match-data';
import { usePilot } from '../lib/pilot';
import { Modal, Notice, useTask } from '../components/ui';
import { dateLabel, LoadState } from '../components/workbench-ui';
import {
  BackupDialog,
  ChallengePoster,
  Garage,
  TankSwitcher,
  type GarageDialog,
} from '../components/WorkshopGarage';
import { WorkshopDesign } from '../components/WorkshopDesign';
import { WorkshopTraining } from '../components/WorkshopTraining';

function Versions({ tank, saved }: { tank: TankDto; saved: (s: string) => void }) {
  const versions = useResource(tank.id + '/' + tank.versionNo, () => api.versions(tank.id));
  const { refresh } = usePilot(),
    task = useTask();
  return (
    <section>
      {versions.data ? (
        <ol className="version-list">
          {versions.data.map((v) => (
            <li key={v.versionNo}>
              <strong>v{v.versionNo}</strong>
              <small>{dateLabel(v.createdAt)}</small>
              {v.versionNo === tank.versionNo ? (
                <span className="acid-badge">当前</span>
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
                  回滚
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
export function WorkshopPage() {
  const { pilot, myTanks, selectedTank } = usePilot(),
    [params, setParams] = useSearchParams();
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState(false),
    [session, reset] = useState(0);
  const tank = draft ? undefined : (myTanks.find((t) => t.id === selectedTank?.id) ?? myTanks[0]),
    review = params.get('review') ?? '';
  const [step, setStep] = useState(1),
    [idea, setIdea] = useState('');
  const [trainingId, setTrainingId] = useState(review);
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
    if (review) {
      setTrainingId(review);
      open('training');
    }
  }, [review]);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => saved(''), 3200);
    return () => clearTimeout(timer);
  }, [message]);
  function close() {
    open('');
    setRestore('');
    if (review)
      setParams(
        (p) => {
          p.delete('review');
          return p;
        },
        { replace: true },
      );
  }
  function switchDraft(blank: boolean) {
    close();
    setDraft(blank);
    reset((n) => n + 1);
    setIdea('');
    setStep(1);
  }
  return (
    <main className="forge-shell">
      <Garage busy={busy} tank={tank} open={open} fresh={() => switchDraft(true)} />
      {rules.error && <LoadState error={rules.error} retry={rules.reload} />}
      <WorkshopDesign
        key={session}
        tank={tank}
        rules={rules.data}
        step={step}
        setStep={setStep}
        setBusy={setBusy}
        setIdea={setIdea}
        active={!dialog}
        onEquipped={() => {
          setDraft(false);
          saved('已上阵！');
        }}
      />
      {message && (
        <div className="copy-toast" role="status">
          {message}
        </div>
      )}
      {dialog === 'garage' && (
        <TankSwitcher
          tank={tank}
          close={close}
          fresh={() => switchDraft(true)}
          switched={() => switchDraft(false)}
        />
      )}
      {dialog === 'versions' && tank && (
        <Modal title="版本历史" close={close}>
          <Versions tank={tank} saved={saved} />
        </Modal>
      )}
      {dialog === 'training' && (
        <Modal title="训练与 AI 复盘" close={close}>
          <WorkshopTraining
            key={pilot?.id}
            tank={tank}
            idea={idea}
            matchId={trainingId}
            setMatch={(id) => {
              setTrainingId(id);
              setParams((p) => {
                p.set('review', id);
                return p;
              });
            }}
            paste={() => {
              close();
              setStep(2);
            }}
          />
        </Modal>
      )}
      {dialog === 'share' && tank && <ChallengePoster tank={tank} close={close} />}
      {dialog === 'backup' && (
        <BackupDialog
          initial={restore}
          close={close}
          onRestored={() => {
            switchDraft(false);
            saved('已恢复车库');
          }}
        />
      )}
    </main>
  );
}
