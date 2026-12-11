import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useResource } from '../lib/match-data';
import { usePilot } from '../lib/pilot';
import { storage } from '../lib/storage';
import { Avatar, Notice, useTask } from '../components/ui';
import { Chips, LoadState } from '../components/workbench-ui';
import { TankPreviewCanvas } from '../renderer/TankPreviewCanvas';

export function ChallengePage() {
  const { tankId = '' } = useParams(),
    rival = useResource(tankId, () => api.tank(tankId));
  const { pilot, selectedTank, myTanks, allTanks } = usePilot();
  const [choice, choose] = useState(''),
    task = useTask(),
    navigate = useNavigate();
  const own =
    myTanks.find((t) => t.id === choice) ?? myTanks.find((t) => t.id === selectedTank?.id) ?? myTanks[0];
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
      {!tank ? (
        <LoadState error={rival.error} retry={rival.reload} />
      ) : (
        <section className="panel matchup">
          <h1>好友挑战</h1>
          <div className="rival-preview">
            <TankPreviewCanvas
              color={Math.max(
                0,
                allTanks.findIndex((t) => t.id === tank.id),
              )}
              label={tank.name + ' 坦克预览'}
            />
          </div>
          <div className="rival-id">
            <Avatar src={tank.avatar} name={tank.name} size={38} />
            <h2>{tank.name}</h2>
            <small className="acid-badge">v{tank.versionNo}</small>
          </div>
          <button className="primary" disabled={!pilot || task.busy} onClick={() => challenge('human')}>
            ⚡ 亲自驾驶迎战
          </button>
          {myTanks.length > 1 && own && (
            <Chips choices={myTanks.map((t) => [t.id, t.name])} value={own.id} choose={choose} />
          )}
          <button className="secondary" disabled={!own || task.busy} onClick={() => challenge('bot')}>
            🤖 派我的 AI 迎战
          </button>
          {!own && (
            <Link className="quiet" to="/workshop">
              去造 AI →
            </Link>
          )}
          <Notice text={task.error} />
        </section>
      )}
    </main>
  );
}
