import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useResource } from '../lib/match-data';
import { usePilot } from '../lib/pilot';
import { storage } from '../lib/storage';
import { Avatar, Icon, Notice, PageHeading, useTask } from '../components/ui';
import { LoadState, SectionTitle } from '../components/workbench-ui';
import { TankPreviewCanvas } from '../renderer/TankPreviewCanvas';

export function ChallengePage() {
  const { tankId = '' } = useParams(),
    rival = useResource(tankId, () => api.tank(tankId));
  const { pilot, selectedTank, myTanks, allTanks } = usePilot();
  const [choice, choose] = useState(''),
    task = useTask(),
    navigate = useNavigate();
  const own =
    myTanks.find(t => t.id === choice) ?? myTanks.find(t => t.id === selectedTank?.id) ?? myTanks[0];
  const tank = rival.data?.tank;
  function challenge(kind: 'human' | 'bot') {
    void task.run(async () => {
      const result = await api.quickPlay({
        seatKind: kind,
        opponentTankIds: [tankId],
        pilotName: pilot?.name,
        pilotTankId: kind === 'bot' ? own?.id : selectedTank?.id,
      });
      storage.remember(result);
      navigate('/rooms/' + encodeURIComponent(result.room.id));
    });
  }
  return (
    <main className="page">
      <PageHeading kicker="FRIEND CHALLENGE  /  1 VS 1" title="好友挑战" />
      {!tank ? (
        <LoadState error={rival.error} retry={rival.reload} />
      ) : (
        <div className="challenge-grid">
          <section className="panel instrument rival-card">
            <SectionTitle code="RIVAL DOSSIER" title="对手档案" aside={<Icon name="target" />} />
            <div className="blueprint rival-preview">
              <span className="draft-cross">+</span>
              <TankPreviewCanvas
                color={Math.max(
                  0,
                  allTanks.findIndex(t => t.id === tank.id),
                )}
                label={tank.name + ' 坦克预览'}
              />
              <code>OPPOSING VEHICLE / TOP VIEW</code>
            </div>
            <div className="garage-name">
              <Avatar src={tank.avatar} name={tank.name} size={46} />
              <div>
                <h2>{tank.name}</h2>
                <span className="strategy-tag">
                  {tank.isBuiltin ? '内置' : '自定义'} · v{tank.versionNo} · SHA{' '}
                  {tank.strategySha256?.slice(0, 10)}
                </span>
              </div>
            </div>
          </section>
          <section className="panel instrument challenge-actions">
            <SectionTitle code="DEPLOYMENT" title="选择出战方式" />
            <div>
              <small className="eyebrow">01 / HUMAN</small>
              <h3>亲自驾驶</h3>
              <p className="muted">坐进驾驶席，在同一张地图与对手交锋。</p>
              <button className="primary" disabled={!pilot || task.busy} onClick={() => challenge('human')}>
                亲自驾驶迎战 <Icon name="arrow" size={16} />
              </button>
            </div>
            <div>
              <small className="eyebrow">02 / AUTOPILOT</small>
              <h3>派出 AI</h3>
              {own ? (
                <>
                  <label className="form-field">
                    出战坦克
                    <select value={own.id} onChange={e => choose(e.target.value)}>
                      {myTanks.map(t => (
                        <option key={t.id} value={t.id}>
                          {t.name} · v{t.versionNo}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button className="secondary" disabled={task.busy} onClick={() => challenge('bot')}>
                    派我的坦克出战 <Icon name="arrow" size={16} />
                  </button>
                </>
              ) : (
                <>
                  <p className="muted">派我的坦克出战需要一台自有坦克。先去工坊创建，再回来迎战。</p>
                  <Link className="secondary" to="/workshop">
                    前往工坊创建坦克 <Icon name="arrow" size={16} />
                  </Link>
                </>
              )}
            </div>
            <Notice text={task.error} />
          </section>
        </div>
      )}
    </main>
  );
}
