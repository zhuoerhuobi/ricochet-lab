import { createRoot } from 'react-dom/client';
import { lazy } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/AppShell';
import { PilotProvider } from './lib/pilot';
import { LobbyPage } from './pages/LobbyPage';
import { RoomsPage } from './pages/RoomsPage';
import { RoomBattlePage } from './pages/RoomBattlePage';
import './styles.css';

const WorkshopPage = lazy(() => import('./pages/WorkshopPage').then(m => ({ default: m.WorkshopPage })));
const ChallengePage = lazy(() => import('./pages/ChallengePage').then(m => ({ default: m.ChallengePage })));
const LabPage = lazy(() => import('./pages/LabPage').then(m => ({ default: m.LabPage })));
const ReplayPage = lazy(() => import('./pages/ReplayPage').then(m => ({ default: m.ReplayPage })));
const RankedPage = lazy(() => import('./pages/RankedPage').then(m => ({ default: m.RankedPage })));

createRoot(document.getElementById('root')!).render(
  <BrowserRouter>
    <PilotProvider>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<LobbyPage />} />
          <Route path="rooms" element={<RoomsPage />} />
          <Route path="rooms/:id" element={<RoomBattlePage />} />
          <Route path="workshop" element={<WorkshopPage />} />
          <Route path="challenge/:tankId" element={<ChallengePage />} />
          <Route path="lab" element={<LabPage />} />
          <Route path="replay/:matchId?" element={<ReplayPage />} />
          <Route path="ranked" element={<RankedPage />} />
        </Route>
      </Routes>
    </PilotProvider>
  </BrowserRouter>,
);
