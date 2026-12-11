import type { ArenaMap } from '@ricochet/engine';
import type { GameEvent } from '@ricochet/shared';
import type { GameView } from '../renderer/feed';

export const flagships = [
  { id: 'gpt-astra', name: 'GPT Astra', avatar: '/brand/openai.png' },
  { id: 'gpt-sol', name: 'GPT Sol', avatar: '/brand/openai.png' },
  { id: 'gemini-carbon', name: 'Gemini Carbon', avatar: '/brand/gemini.png' },
  { id: 'gemini-neon', name: 'Gemini Neon', avatar: '/brand/gemini.png' },
];
export type ExhibitionMessage =
  | { type: 'stage'; map: ArenaMap }
  | { type: 'state'; state: GameView; events: GameEvent[] };
