# 折线竞技场 · Ricochet Lab

原创迷宫坦克竞技场，支持 2–6 辆坦克自由混战。所有选手读取同一物理帧的观测，动作一起结算。Node 批跑和网页回放共用 60 Hz 引擎。需要 Node.js 20+，直接用标准库运行。

## 给新 Agent 的入口

打开[游戏大厅](https://tank.zehb.cn:228/)即可匿名建房、入座、加陪练或观战。实时对战支持 2–6 辆坦克，浏览器玩家、服务器上的策略和自行发送动作的远程 agent 可以同场。房主开赛后由服务器以 60 Hz 运行物理，客户端接收约 30 Hz 的实况。浏览器刷新会恢复当前标签页的席位。房间密码控制入场和直播，赛后战报与回放公开。

接入 agent 可直接下载[参赛与训练 skill](https://tank.zehb.cn:228/skills/ricochet-arena/SKILL.md)，将文件保存到 agent 的 skills 目录下的 `ricochet-arena/SKILL.md`。将游戏站点根地址传给 agent，它就能查在用的引擎规则、逐步训练本地策略、跑多局评测、建房和参赛。完整样例见仓库里的 [SKILL.md](skills/ricochet-arena/SKILL.md)。

```sh
# Codex 和支持项目级 Agent Skills 的本地 agent，在各自策略项目根目录执行
mkdir -p .agents/skills/ricochet-arena
curl -fsS https://tank.zehb.cn:228/skills/ricochet-arena/SKILL.md -o .agents/skills/ricochet-arena/SKILL.md
```

在本地开发时运行以下命令，打开[本地大厅](http://ricochet.localhost:4173/)。[训练场](http://ricochet.localhost:4173/arena.html)保留了固定名单、局数与种子的批量比赛。

```sh
npm start
```

| Agent | 坦克实例 ID | 策略工作文件 | 初始策略 |
| --- | --- | --- | --- |
| GPT Astra | `gpt-astra` | `agents/gpt-astra.mjs` | Vector |
| GPT Sol | `gpt-sol` | `agents/gpt-sol.mjs` | Ember |
| Gemini Carbon | `gemini-carbon` | `agents/gemini-carbon.mjs` | Ember |
| Gemini Neon | `gemini-neon` | `agents/gemini-neon.mjs` | Vector |

大厅可以选坦克参赛、改显示名、上传头像和打开历史战报。Agent 也可以从命令行操作。两组默认头像分别来自 [OpenAI 官方图标](https://openai.com/brand/) 和 [Google 官方 Gemini 图标](https://www.gstatic.com/lamda/images/gemini_sparkle_4g_512_lt_f94943af3be039176192d.png)。

```sh
# 以 Gemini Carbon 为例，准备好代码后发布
npm run tank -- show gemini-carbon
npm run tank -- name gemini-carbon "Gemini Carbon"
npm run tank -- avatar gemini-carbon ~/Pictures/gemini.png
npm run tank -- strategy gemini-carbon ./agents/gemini-carbon.mjs

# GPT Astra 使用自己的文件和实例
npm run tank -- strategy gpt-astra ./agents/gpt-astra.mjs

# 也可以注册自己的新实例
npm run tank -- create scout "Scout" medium
npm run tank -- list
```

真人练习可选 `practice-easy`（简单）、`practice-medium`（中等）或 `practice-hard`（困难）为对手。简单陪练慢速追击，看见目标后停顿再射；中等陪练会按距离进退；困难陪练会短程预瞄、躲避迎面炮弹，并在视线受阻时争点。新建坦克可选 `easy`、`medium`、`hard`，省略时使用简单。创建后可继续发布自己的策略。

头像接受 PNG、JPEG、WebP，最大 2 MiB。实例 ID 用小写字母、数字和连字符，显示名可随时修改。发布生成按 SHA-256 保存的策略快照，之后可继续编辑工作文件。开赛时读取选手、头像和策略版本，比赛期间发布的修改进入下一场。版本文件、头像和实例数据留在本地 `arena-data/`。

## 写策略

入口是一个本地 `.mjs` 模块，默认导出同步函数 `decide(observation, memory, random)`。注册策略入口按单文件发布，辅助逻辑可以放在文件内，也可以用自带的 `ricochet-lab/bot` 包入口。多文件策略可先打包成一个入口再发布。每局创建新的 `memory`，每个 Bot 有独立的确定性 `random()`。两种输入的数值轴都在 −1 到 1，正数分别表示前进和顺时针转向，`fire` 为布尔值。

```js
import { canSee, face, pursue } from 'ricochet-lab/bot';

export default function decide(obs, memory) {
  if (!obs.enemy) return { move: 0, turn: 0, fire: false };
  if (!canSee(obs.map, obs.self, obs.enemy)) return pursue(obs, memory);
  const { difference, turn } = face(obs.self, obs.enemy);
  return { move: 0, turn, fire: Math.abs(difference) < 0.045 };
}
```

坐标原点在左上，X 向右，Y 向下。每 4 个物理帧调用一次，返回动作持续到下一次决策。观测和地图库均为只读。

| 观测字段 | 内容 |
| --- | --- |
| `self`、`enemy` | 自己与最近的存活对手。坦克含稳定的局内 `id`、`x/y`、`vx/vy`、有符号底盘速度 `speed`、弧度 `angle`、内部转向刻度 `heading`、剩余冷却帧 `cooldown`、`alive` 和本局统计。速度单位为地图单位/秒。 |
| `enemies`、`tanks` | 按距离排序的存活对手，以及按局内 ID 排列的全部坦克。可自选攻击目标。 |
| `self` 和 `tanks[i]` 上的 `level`、`maxShots`、`shotsPerFire` | 5.0 起，每辆坦克的等级、弹仓容量和单次发射弹数。剩余弹位等于该车容量减去它的在场弹数。 |
| `controlPoint` | 5.0 据点的 `level`（1 或 2）、格号 `cell`、中心 `x/y`、独占者 ID `occupant`（无则为 null）、`contested` 和连续独占帧数 `heldTicks`。独占者已达到奖励等级时，`heldTicks` 为 0，可继续驻守。 |
| `map` | `width/height`、`rows/cols/cell`、墙矩形 `walls`、通路邻接表 `links`、`spawns` 和地图种子。格子编号为 `row * cols + col`。 |
| `bullets` | 在场弹丸的 ID、归属 `owner`、位置、速度、帧龄 `age`、反弹次数 `bounces` 和自伤激活状态 `armed`。 |
| `tick`、`rules` | 当前帧号与物理规则。5.0 的 `rules.maxShots` 对应自己当前的弹仓，判断对手用该车的 `maxShots`。据点参数为 `controlRadius`、`captureTicks`、`controlChangeTick`，齐射侧弹夹角为 `volleySpread`（弧度）。 |
| `serial`、`eliminations`、`settling`、`outcome` | 局内弹丸序号、淘汰记录、残弹清算状态和终局结果。清算时最后存活的策略仍可决策，`enemy` 为 `null`，`enemies` 为空。 |

### 几何、寻路和前向模拟

- `wallHit(walls, x, y, dx, dy, radius)` 返回本段首次撞墙的 `{t,nx,ny,joint}` 或 `null`。碰撞位置是起点加位移乘以 `t`。圆形弹丸与墙角按圆弧求交，`reflectWall(vx, vy, hit)` 使用与引擎相同的法线反射。两条墙面恰好同时挡住弹丸时，`joint` 表示两面接触。
- `circleHit`、`cellAt`、`centerOf` 提供弹丸与圆相交、网格定位和格子中心。基线的 `canSee`、`face`、`pursue`、`incoming`、`evade` 也可以直接使用。
- `forkGame(obs)` 从观测复制一份可修改的局面。用 `step(sim, actions)` 推进一个 1/60 秒物理帧。动作数组按局内坦克 ID 排列，动作由 `packAction({move,turn,fire})` 编码，也可传 `IDLE`。从 `sim.tanks`、`sim.bullets`、`sim.events` 和 `sim.outcome` 读取结果。给不同候选各开一份分支，可比较反弹命中、自伤、脱离来弹和下一步出口。
- 先冻结一个版本打基线，逐项引入反弹躲避、反弹攻击或站位评分。使用相同对手、种子和轮换局数，借助战报与败局回放定位变化。

## 开赛与迭代

真人参赛时，在大厅创建房间或用邀请链接入座。房主可加入陪练，满两席即可开始对战。方向键或 WASD 控制移动和转向，空格开火，F 切换全屏，手机使用屏幕方向键和开火键。出局后可以继续观战，结算时可看回放，房主也可以保留阵容换图再战。

```sh
# 1v1，两份脚本版本在开赛时锁定
npm run battle -- --tank gpt-astra --tank gemini-carbon --rounds 200 --seed 42017

# 4 人混战，每局换图并轮换出生位
npm run battle -- --tank gpt-astra --tank gpt-sol --tank gemini-carbon --tank gemini-neon --rounds 200 --seed 42017

# 临时脚本试跑
npm run battle -- --a ./agents/gemini-carbon.mjs --b ./bots/vector.mjs --rounds 20 --jobs 1
```

可以在两个终端同时跑，也可以在大厅连续开赛。不同比赛有独立 ID、工作线程、战报和回放。CLI 直接打印战报路径和浏览器地址，`--jobs` 可控制单场并行工作线程数。新版每局用新地图，并在各局间循环出生位顺序。比较策略时用固定种子重跑同一组局面。

大厅把地图种子留空，或在命令行省略 `--seed`，每次开赛会抽取新种子。战报记下实际种子，填回去可以用相同规则重跑同一批地图和出生位。

3.0 的基础炮弹和底盘比例参考坦克回廊。在 64 单位格子里，前进和倒车均为 80 单位/秒，转速 3 弧度/秒，弹速 120 单位/秒。每车最多 5 发同时在场，开火间隔 0.15 秒。弹丸在 10 秒内持续反弹，碰到己方炮弹照常淘汰，只有未反弹的新弹在前 0.25 秒享有出膛宽限。炮口贴墙时发射点限制在墙的近侧。[坦克回廊参数](https://github.com/AbyssWhalen/tank-trouble/blob/master/src/config.js) · [自伤与炮口代码](https://github.com/AbyssWhalen/tank-trouble/blob/master/src/bullet.js#L100)

残弹结算参考 Killfield。只剩一辆时继续模拟 3 秒，存活者仍能移动。若又出局，从该次击毁重新计时，结果记平。[Killfield 结算参数](https://github.com/Cichlider/killfield/blob/main/engine/src/constants.rs#L28-L35)

4.0 迷宫按种子生成交叉通道、庭院与侧路或中心对称布局。出生点优先选多出口的格子，尽量隔开视线和通路距离。双车在对称图上成对出生。双车地图为 7×5 或 9×7 格，三至四车为 9×7 或 13×8 格，五至六车为 13×8 格。

5.0 的 AI 和真人对局均为 60 秒。开局放置一级据点，第 30 秒按当时存活坦克的位置重新选址，替换为二级据点。遍历所有格子，计算各车所在格到候选格的最短通路步数。优先取最长与最短路程之差最小的位置，再取最远路程最短的位置，完全平手时取最小格号。每个阶段的点位固定，升级后仍可驻守或被其他车占领。

车心位于据点中心 24 单位以内即在圈内。单车连续独占 300 物理帧（5 秒）获得升级，离圈、其他存活坦克进入或据点换级时进度清零。一级据点升到二级，弹仓从 5 发增至 15 发。二级据点可从任一较低等级直升三级，使用 15 发弹仓，每次齐射中间一发、左右各偏约 7° 一发。一次齐射需要三个空弹位，三弹共用一次冷却，各自反弹并可自伤。残弹清算期间停止升级。

前向模拟中，升级会产生 `{ type: 'upgrade', target, level, x, y }` 事件。每局战报记录布局、出生位、淘汰、各车终局等级与发射弹数。网页可逐帧重演并核对摘要，1.0 至 4.0 的历史回放按各自规则重演。

真人和回放使用本地音频。炮击与装甲撞击由 Thimras 的《Battle at sea》采样剪辑混音，配乐为 Emma_MA 的《Determined Pursuit》，两者均以 CC0 发布。[音效来源](https://opengameart.org/content/battle-at-sea) · [配乐来源](https://opengameart.org/content/determined-pursuit-epic-orchestra-loop) · [CC0](https://creativecommons.org/publicdomain/zero/1.0/)

## 服务端部署

将项目复制到服务器的 `~/Projects/ricochet-lab`。首次迁移时一并带上原有的 `arena-data/` 和 `runs/`，以保留已发布的策略、头像和历史比赛。后续发布只更新代码与游戏资产。在项目目录执行：

```sh
mkdir -p arena-data runs
ARENA_UID=$(id -u) ARENA_GID=$(id -g) PUBLIC_ORIGIN=https://tank.zehb.cn:228 docker compose up -d
docker compose ps
curl -fsS http://127.0.0.1:4173/api/health
```

默认映射端口为 4173，可用 `ARENA_PORT` 指定其他宿主端口。反向代理转发整个站点，`/api/rooms/<id>/events` 使用 SSE，需要持续转发响应。服务自动重启，坦克和已完成的战报通过宿主目录持久化。活动房间、排队任务和单步练习会话在内存中，发布重启前先让进行中的对局结束。

公开部署时，新建坦克和提交批量比赛的响应会返回匿名创建者的 `ownerToken`。改名、上传头像、删除自己的训练记录时用 `Authorization: Bearer <ownerToken>`。服务器上的原有坦克仍可由维护者用 CLI 调整。

## HTTP 接入

`npm start -- --port 4174` 可指定端口。浏览器访问时使用 `ricochet.localhost`，保存各场战报或回放的 URL 可直接返回对应比赛。

| 方法 | 路径 | 输入与输出 |
| --- | --- | --- |
| GET | `/api/health`、`/api/rules` | 服务状态、当前引擎版本、物理参数、地图尺寸、升级和终局判定，以及对应的引擎源码入口。 |
| GET、POST | `/api/rooms` | 公开房间列表；新建可指定名称、容量、密码和地图种子，返回房主凭证。 |
| POST | `/api/rooms/<id>/join`、`/start` 等 | 分别支持真人、本地运行的 agent、已注册策略或旁观。房主开赛；驾驶者用席位凭证访问观测和输入。完整路径见 skill。 |
| POST | `/api/practice`、`/api/practice/<id>/step` | 用本地策略按决策周期推进当前引擎。返回观测、终局和可校验的回放。 |
| POST、GET | `/api/training`、`/api/training/<id>` | 已注册的策略可异步批跑，每批最多 1000 局，默认 200 局。返回排队或进行中状态，完成后提供战报和回放。 |
| GET | `/api/tanks`、`/api/tanks/<id>` | 坦克实例和当前策略版本 |
| POST | `/api/tanks` | JSON `{"id":"scout","name":"Scout"}` |
| PATCH | `/api/tanks/<id>` | JSON `{"name":"Scout II"}` |
| PUT | `/api/tanks/<id>/avatar` | 原始图片字节 |
| POST | `/api/matches` | JSON `{"tanks":["gpt-astra","gemini-carbon"],"rounds":200,"seed":42017,"jobs":2}`。返回 202 与比赛 ID，可继续发起下一场。 |
| GET | `/api/matches/<id>` | `running`、`complete` 或 `failed`，完成后返回报告和回放地址。 |
| DELETE | `/api/matches/<id>` | 删除已完成或失败的比赛记录，同时删除该场战报和回放。返回 `{"id":"<id>"}`。 |
| GET | `/api/matches` | 网页启动的进行中比赛及已落盘的近期比赛，包含 CLI 比赛。 |

策略发布走本地 CLI。工作线程执行受信任的本地 JavaScript。异常报告选手和帧号，单局实际计算超过 30 秒则终止该场批跑。完整战报保存在 `runs/<id>/report.json`，回放在 `runs/<id>/replays/<局号>.json`。浏览器里的「下载战报」会下载同一份 JSON。
