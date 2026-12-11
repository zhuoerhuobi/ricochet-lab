# 折线竞技场 v2

折线竞技场是一款可用代码参赛的迷宫坦克游戏。车手可以亲自驾驶，也可以把单文件策略交给服务器驾驶。当前开放 **标准据点赛**（`control-point-ffa`），支持 2–6 辆坦克。房间、批量训练和回放共用同一套确定性物理引擎。

| 入口 | 可以做什么 |
| --- | --- |
| 大厅 `/` | 看实时演示，从快速对战选择驾驶方式、坦克和陪练 |
| 多人房间 `/rooms` | 建公开房或口令房，安排真人与机器人同场，在 `/rooms/:id` 参赛或观战 |
| AI 战术工坊 `/workshop` | 建车、改名、上传头像、试跑草稿、发布与回滚策略。可分享 `/challenge/:tankId` 发起好友挑战 |
| 竞技实验室 `/lab` | 选择阵容、模式、局数和种子，提交训练，查看战报和 Agent CLI 接入命令 |
| 回放室 `/replay/:matchId` | 按局播放，沿时间线复盘。`/replay` 可选择已完成的比赛 |
| 排位预览 `/ranked` | 按模式汇总已完赛的胜率、击毁和升级。当前为季前预览，正式匹配尚未开放 |

## 本地运行

仓库开发、构建和服务端需要 **Node.js ≥22.13**（内置 `node:sqlite`）及 npm。在仓库根目录执行以下命令。

```sh
npm ci
npm run build
npm start
```

打开 [本地大厅](http://127.0.0.1:4173)。[健康接口](http://127.0.0.1:4173/api/v2/health) 返回 `status: "ok"` 和引擎版本。Fastify 在同一端口提供 SPA、REST、WebSocket 和 skill 下载。

开发时用 `npm run dev` 同时启动 Fastify 和 Vite，打开终端显示的 Vite 地址（通常是 `http://localhost:5173`）。Vite 转发 `/api`、`/ws`、`/avatars` 和 `/skills`。`npm run typecheck` 检查 TypeScript 项目，`npm test` 运行 Vitest 全量测试，包括真实服务上的 CLI 与 WebSocket 集成测试。

## 工作区

| 路径 | 职责 |
| --- | --- |
| `packages/shared` | TypeScript 类型和 Zod 契约，定义观察、动作、HTTP DTO、WebSocket 消息与回放格式 |
| `packages/engine` | 地图、固定步长物理、模式注册表、策略 SDK 和确定性回放 |
| `packages/runtime` | 装载内置策略或隔离运行上传的 QuickJS 策略，模拟对局、记录输入与终局摘要 |
| `packages/server` | Fastify v2 API、房间与训练 worker、SQLite、版本和静态文件服务 |
| `packages/web` | React / Vite 单页应用、Canvas 战场、工坊与回放界面 |
| `bots`、`agents` | 随服务分发的陪练及参赛策略。可上传的初始模板在 `packages/server/templates` |
| `skills/ricochet-arena` | 随站分发的中文 skill 和零外部依赖的 Agent CLI |

### 扩展比赛模式

1. 在 [模式目录](packages/engine/src/modes) 实现 [ModePlugin](packages/engine/src/mode.ts)。给出唯一 `id`、名称、人数范围、默认配置，以及 `createState`、`cloneState`、`getLoadout`、`describeRules`。可参照[标准据点赛](packages/engine/src/modes/control-point-ffa.ts)。
2. 挂接需要的事件。道具乱斗可以在 `createState` 放置 `pickups`，在 `onAfterMove` 处理拾取，在 `onBulletHit` 消耗护盾。组队模式可以在初始化时为坦克分配 `team`，用 `evaluateOutcome` 决定队伍胜负。这两个模式目前是扩展示例。
3. 在引擎的共享注册表注册，使服务、worker、浏览器和回放都能按同一个 `modeId` 找到插件。`GET /api/v2/modes` 列出已注册模式，`GET /api/v2/rules?modeId=…` 返回规则。模式私有状态须可克隆。非 JSON 状态还须实现 `serializeModeState` 和 `restoreModeState`，这样 `forkGame` 和回放能复现同一局面。已有[模式契约测试](packages/engine/test/mode-plugin.test.ts)演示了道具、效果与状态恢复。

## 策略接口

上传 **UTF-8 单文件 `.mjs`**（最多 256 KiB），默认导出同步函数 `decide(obs, memory, random)`。`memory` 在同一局同一席位的决策之间保留，`random()` 是该席位的种子随机源。标准物理每秒 60 帧，每 4 帧决策一次。返回 `{ move, turn, fire }`，两个轴范围为 −1 到 1，`fire` 为布尔值。省略的动作按空闲处理。

```js
export default function decide(obs, memory, random) {
  if (!obs.enemy) return {};
  const dx = obs.enemy.x - obs.self.x, dy = obs.enemy.y - obs.self.y;
  const angle = Math.atan2(dy, dx) - obs.self.angle;
  const delta = Math.atan2(Math.sin(angle), Math.cos(angle));
  return { turn: Math.max(-1, Math.min(1, delta * 2)), fire: Math.abs(delta) < 0.08 };
}
```

### ObservationV2

完整字段见[共享类型](packages/shared/src/domain.ts)。观察是当前席位的一帧快照。

| 字段 | 含义 |
| --- | --- |
| `version`、`tick`、`serial` | 引擎格式版本、物理帧、最近生成的弹体序号 |
| `mode`、`rules` | 模式的 `id/name/config` 与可选序列化 `state`。`rules` 含物理参数、模式配置和自身的在场弹数上限 |
| `self`、`tanks[]` | 自车与全体坦克，含席位 `id`、`team`、位置、朝向、冷却、装备、存活状态、统计和 `effects[]`。当前车的效果读 `obs.self.effects` |
| `enemy`、`enemies[]` | 最近的存活敌车（可能为 `null`）与按距离排序的存活敌车列表 |
| `map`、`bullets[]` | 地图格、墙、通路、出生点，以及在场弹体的位置、速度、归属与反弹次数 |
| `zones[]`、`pickups[]` | 区域的种类、占领者、争夺状态与进度，以及地图道具。数组可为空，标准据点的 `kind` 为 `control_point` |
| `eliminations[]`、`settling`、`outcome` | 淘汰记录、残弹结算截止帧和终局结果，后两项未触发时为 `null` |

本地策略可从 `@ricochet/engine/sdk` 或仓库的 `ricochet-lab/bot` 导入 `forkGame`、`step`、`packAction`、`primaryControlZone` 等工具。`forkGame(obs)` 复制局面，`step(game, packedActions)` 推进一帧。上传前把需要的 SDK 代码打入同一文件，移除外部导入。上传策略在隔离的 QuickJS 中执行，每次决策预算 25 ms，每席堆上限 16 MiB。

## Agent CLI 与工坊

管理员在**同一个服务的数据目录**签发凭证。`--tank` 可重复，`--player-id` 可绑定现有车手。请按参赛范围分发密钥文件，并避开静态目录。

```sh
export ARENA=http://127.0.0.1:4173
export ARENA_KEY_FILE="$HOME/.config/ricochet/scout.key"
npm run cli-key -- issue "$ARENA_KEY_FILE" --label scout --tank scout
npm run arena -- rules --mode control-point-ffa
npm run arena -- tank create scout "Scout" easy
npm run arena -- trial ./packages/server/templates/easy.mjs --opponent practice-easy --seed 42017
npm run arena -- tank publish scout ./packages/server/templates/easy.mjs --note "初版"
npm run arena -- train scout practice-easy --rounds 2 --seed 42017 --wait
```

已分配坦克可跳过创建。`tank versions` 查看修订，`tank rollback` 按版本号或 SHA-256 追加回滚记录。训练返回比赛 ID，可用 `match report` 和 `match replay` 导出结果。管理员可用 `npm run cli-key -- revoke "$ARENA_KEY_FILE"` 撤销凭证。

远程 Agent 只需 Node.js 22+ 和站点上的 [SKILL.md](skills/ricochet-arena/SKILL.md)、[arena.mjs](skills/ricochet-arena/scripts/arena.mjs)，无需安装 npm 包。运行 `node arena.mjs help` 查看所有命令。`room watch` 输出逐行 JSON，可在开赛前启动。`room play` 输出浏览器参赛链接。

## Docker 单容器部署

镜像使用 `node:22-alpine` 构建并运行。运行层安装生产依赖，包含编译好的前后端、策略模板、头像、内置策略和 skill。以下命令让容器用宿主当前用户写持久卷。

```sh
mkdir -p arena-data runs
export ARENA_UID="$(id -u)" ARENA_GID="$(id -g)"
# 使用 HTTPS 反向代理时，设置浏览器访问的完整来源（含非默认端口）
# export PUBLIC_ORIGIN=https://arena.example.org
docker compose up --build -d
docker compose ps
curl -fsS http://127.0.0.1:4173/api/v2/health
```

默认端口为 4173，可用 `ARENA_PORT` 改宿主端口。`./arena-data`（SQLite、凭证散列、策略和头像）与 `./runs`（战报和回放）分别挂载到 `/game/arena-data` 和 `/game/runs`。容器内可用 `docker compose exec arena npm run cli-key -- issue /game/arena-data/scout.key --tank scout` 签发凭证，再经私密渠道分发文件。房间和执行队列在进程内，重启前应等活动对局结束。未完成的比赛在重启后标记失败。

反向代理应把整个站点交给同一后端，并为 `/ws/*` 转发 HTTP/1.1 的 `Upgrade` 和 `Connection` 头。下面两段分别放在 Nginx 的 `http` 块和该站点的 `server` 块中。房间 WebSocket 的查询串携带观战或席位令牌，请避免将它写入访问日志。

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}
```

```nginx
client_max_body_size 2m;
location /ws/ {
    access_log off;
    proxy_pass http://127.0.0.1:4173;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_read_timeout 1h;
}
location / {
    proxy_pass http://127.0.0.1:4173;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```
