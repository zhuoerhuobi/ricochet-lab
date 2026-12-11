import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { PilotProfileDto, TankDto } from '@ricochet/shared';
import { api, messageOf } from './api';
import { storage } from './storage';

interface PilotContextValue {
  pilot: PilotProfileDto | null;
  myTanks: TankDto[];
  allTanks: TankDto[];
  selectedTank: TankDto | null;
  error: string;
  refresh(): Promise<void>;
  recoverProfile(token: string): Promise<void>;
  updatePilot(name: string): Promise<void>;
  selectTank(id: string): Promise<void>;
}
const PilotContext = createContext<PilotContextValue | null>(null);
async function load() {
  const garage = await api.bootstrap();
  return { garage, tanks: await api.tanks() };
}
export function PilotProvider({ children }: { children: ReactNode }) {
  const [pilot, setPilot] = useState<PilotProfileDto | null>(null);
  const [myTanks, setMine] = useState<TankDto[]>([]),
    [allTanks, setAll] = useState<TankDto[]>([]);
  const [error, setError] = useState('');
  const serial = useRef(0);
  const pending = useRef<{ token: string | null; job: ReturnType<typeof load> } | null>(null);
  const refresh = useCallback(async () => {
    const run = ++serial.current, token = storage.pilotToken();
    try {
      if (!pending.current || pending.current.token !== token) pending.current = { token, job: load() };
      const { garage, tanks } = await pending.current.job;
      if (run !== serial.current) return;
      if ('token' in garage) storage.savePilot(garage.token);
      setPilot(garage.pilot);
      setMine(garage.tanks);
      setAll(tanks);
      setError('');
    } catch (e) {
      if (run === serial.current) setError(messageOf(e));
    } finally {
      if (run === serial.current) pending.current = null;
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const selectedTank =
    allTanks.find(t => t.id === pilot?.selectedTankId) ??
    myTanks[0] ??
    allTanks.find(t => t.id === 'gpt-astra') ??
    null;
  return (
    <PilotContext.Provider
      value={{
        pilot,
        myTanks,
        allTanks,
        selectedTank,
        error,
        refresh,
        recoverProfile: async token => {
          const restored = await api.recover(token);
          storage.savePilot(restored.token);
          setPilot(restored.pilot);
          setMine(restored.tanks);
          await refresh();
        },
        updatePilot: async name => setPilot(await api.updatePilot({ name })),
        selectTank: async selectedTankId => setPilot(await api.updatePilot({ selectedTankId })),
      }}
    >
      {children}
    </PilotContext.Provider>
  );
}
export function usePilot() {
  const value = useContext(PilotContext);
  if (!value) throw new Error('PilotProvider is missing');
  return value;
}
