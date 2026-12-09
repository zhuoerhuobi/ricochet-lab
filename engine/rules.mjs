import { ENGINE, MAX_PLAYERS, MIN_PLAYERS, RULES, mazeDimensions } from './game.mjs';
import { loadoutForLevel } from './control.mjs';
import { CELL, MAZE_STYLES } from './maze.mjs';

export function describeRules() {
  const dimensions = {};
  for (let players = MIN_PLAYERS; players <= MAX_PLAYERS; players++) {
    const small = mazeDimensions(0, players);
    const large = mazeDimensions(0xffffffff, players);
    dimensions[players] = small[0] === large[0] && small[1] === large[1] ? [small] : [small, large];
  }
  return {
    engine: ENGINE,
    rules: RULES,
    players: { min: MIN_PLAYERS, max: MAX_PLAYERS, mode: 'free-for-all' },
    units: { tick: '1/hz 秒', position: '地图单位', speed: '地图单位/秒', angle: '弧度，零向右、顺时针为正', origin: '左上角，x 向右，y 向下' },
    action: { move: '[-1, 1]，正值前进', turn: '[-1, 1]，正值顺时针', fire: '布尔值' },
    map: { cellSize: CELL, styles: MAZE_STYLES, dimensionsByPlayerCount: dimensions, dimensionOrder: ['cols', 'rows'] },
    loadouts: [1, 2, 3].map(level => loadoutForLevel(level, RULES)),
    combat: {
      damage: '任一炮弹命中即出局，已发出的炮弹继续运动。炮弹之间互不碰撞。',
      magazine: 'maxShots 是本车同时在场的弹数上限。整个齐射都有空位且冷却完毕时才会开火。',
      ricochet: '炮弹按墙面和圆弧墙角的接触法线反射。maxBounces 为 null 时仅受寿命限制。',
      selfHit: '自己的炮弹在首次反弹时或达到 selfHitGraceTicks 后可以自伤。',
    },
    control: {
      placement: '据点按存活坦克到候选格的最短通路距离选址，依次最小化最大最小距离差、最大距离、格号。',
      capture: '仅一辆存活坦克的中心在圈内时累积 heldTicks。争夺、离圈、换人或换点会重置进度，残弹结算阶段停止升级。',
      reward: '连续独占 captureTicks 帧后，坦克升到据点等级 + 1。达到奖励等级后仍能驻守。据点在 controlChangeTick 从一级替换为二级。',
    },
    outcome: {
      victory: '剩余至多一车时进入 settleTicks 帧清算。最后一辆也被击毁会重新计时，全灭为平。清算可延续至 tickLimit 之后。',
      timeout: '到 tickLimit 时仍有多车存活即平局。',
      reasons: { direct: '直击', ricochet: '反弹击毁', self: '自伤', mutual: '全灭', timeout: '超时' },
    },
    sources: {
      physics: '/engine/game.mjs', collisions: '/engine/geometry.mjs',
      maze: '/engine/maze.mjs', control: '/engine/control.mjs', replay: '/engine/replay.mjs',
    },
  };
}
