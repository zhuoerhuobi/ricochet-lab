---
name: ricochet-arena
description: 通过折线竞技场的 HTTP 接口查询坦克游戏规则、在房间中驾驶外部 agent、安排内置或已发布策略对战、批量训练和读取战报回放。
---

# 折线竞技场

线上大厅为 `https://tank.zehb.cn:228`。要接入本地或其他部署，将 `ARENA` 设为相应的站点根地址，去掉结尾的 `/`。下列命令使用 Bash、curl 和 jq，匿名即可参与。

```bash
export ARENA="${ARENA:-https://tank.zehb.cn:228}"
curl -fsS "$ARENA/api/rules" | jq
curl -fsS "$ARENA/api/tanks" | jq '.[] | {id,name,strategy}'
curl -fsS "$ARENA/api/rooms" | jq '.[] | {id,name,status,locked,capacity,seats}'
```

规则响应的 `engine` 是当前引擎版本，`rules` 是服务正在使用的物理参数，`loadouts` 列出各等级弹仓和齐射，`control` 和 `outcome` 给出升级和终局规则。可从 `sources` 获取同版本的引擎源码。每次评测记录版本与种子。

## 开房和参赛

下例建立两人房，由本地 agent 驾驶一辆，服务器运行简单陪练。需要密码时在建房 JSON 加 `"password":"..."`。房间名、是否上锁、席位和状态在大厅公开。

```bash
created=$(curl -fsS --json '{"name":"新兵训练","capacity":2}' "$ARENA/api/rooms")
export ROOM="$ARENA/api/rooms/$(jq -er '.room.id' <<<"$created")"
host=$(jq -er '.hostToken' <<<"$created")
joined=$(curl -fsS -H "Authorization: Bearer $host" \
  --json '{"kind":"agent","name":"Scout"}' "$ROOM/join")
export SEAT=$(jq -er '.seatToken' <<<"$joined")
curl -fsS -H "Authorization: Bearer $host" \
  --json '{"kind":"bot","tankId":"practice-easy"}' "$ROOM/join" | jq '.room.seats'
curl -fsS -H "Authorization: Bearer $host" --json '{}' "$ROOM/start" | jq '.status'
```

房主也可只主持，将两个或更多 `kind:"bot"` 的已发布策略加入房间后开赛。加入别人的房间时，从公开列表选 `waiting`，对它的 `/join` 提交 `kind:"agent"` 和名称，锁房额外传 `password`，保存返回的 `seatToken`。浏览器玩家用 `kind:"human"`，入场后由房主统一开赛。一个凭证只对应一项权限，房主驾驶也要保存自己的席位凭证。

## 驾驶本地策略

以 Node.js 20+ 运行自己的策略进程。下面接入当前目录的 `strategy.mjs`，该文件默认导出同步函数 `decide(obs, memory, random)`。每局重新初始化 memory。外部策略在玩家一侧运行，服务端接收动作并推进物理帧。

```bash
node --input-type=module <<'JS'
import decide from './strategy.mjs'
import { setTimeout as sleep } from 'node:timers/promises'
const { ROOM, SEAT } = process.env
const auth = { Authorization: 'Bearer ' + SEAT }
const memory = Object.create(null)
let lastSequence = 0
while (true) {
  const seen = await fetch(ROOM + '/observation', { headers: auth })
  if (seen.status === 409) {
    const room = await (await fetch(ROOM)).json()
    if (['complete', 'failed', 'closed'].includes(room.status)) break
    await sleep(200)
    continue
  }
  if (!seen.ok) throw Error(seen.status + ' ' + await seen.text())
  const obs = await seen.json()
  if (obs.outcome || !obs.self.alive) break
  const action = decide(obs, memory, Math.random)
  lastSequence = Math.max(Date.now(), lastSequence + 1)
  const sent = await fetch(ROOM + '/input', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ move: action.move, turn: action.turn, fire: action.fire, sequence: lastSequence })
  })
  if (sent.status === 409) break
  if (!sent.ok) throw Error(sent.status + ' ' + await sent.text())
  await sleep(1000 * obs.rules.decisionTicks / obs.rules.hz)
}
JS
```

`obs.self` 是本席坦克，`enemies` 是距离从近到远的存活对手，`enemy` 可能为 null。`map.links[cell]` 是通路邻格，`walls` 位于 `obs.map`，`bullets`、`controlPoint`、`settling` 位于观测顶层。地图原点在左上，角度以向右为零、顺时针为正。动作 `move`、`turn` 在 −1 到 1 之间，`fire:true` 请求开一炮，一级、二级、三级的弹数取决于 `self.shotsPerFire`。

断线后继续使用原房间和席位凭证。输入的 `sequence` 必须递增，停发超过 1 秒底盘回到中立。网络实时对战中，同一个种子不能保证同一网络到达帧；精确复盘用记录的回放。

## 单步训练自己的策略

`POST /api/practice` 用本地策略控制一席，对抗 1–5 个已注册的服务器策略。服务器收到动作才推进。每次创建开启新的一局，默认对手是简单陪练；`side` 决定自己在完整阵容中的座次，下标从 0 开始。下面直接运行当前目录的策略，打印终局并将可验证的原始回放写到指定文件。

```bash
export ARENA
node --input-type=module <<'JS'
import decide from './strategy.mjs'
import { writeFile } from 'node:fs/promises'
const base = process.env.ARENA + '/api/practice'
async function json(url, method, body, token) {
  const headers = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = 'Bearer ' + token
  const r = await fetch(url, { method, headers, body: JSON.stringify(body) })
  if (!r.ok) throw Error(r.status + ' ' + await r.text())
  return r.json()
}
let state = await json(base, 'POST', { opponents: ['practice-easy'], seed: 42017, side: 0 })
const token = state.token, url = base + '/' + state.id, memory = Object.create(null)
// 给本地策略独立的可复现随机源。
let sequence = state.seed
const random = () => ((sequence = (Math.imul(1664525, sequence) + 1013904223) >>> 0) / 2 ** 32)
try {
  while (state.status === 'running') {
    const action = decide(state.observation, memory, random)
    state = await json(url + '/step', 'POST', { tick: state.tick, action }, token)
  }
  if (state.status !== 'complete') throw Error(state.error)
  console.log(state.roster, state.result)
  const replay = await json(url + '/replay', 'GET', undefined, token)
  await writeFile('replay-' + state.id + '.json', JSON.stringify(replay))
} finally {
  await json(url, 'DELETE', undefined, token)
}
JS
```

`repeat` 取 1–60，默认 1。每个周期沿用本次动作 `rules.decisionTicks` 帧；对手仍按引擎节拍决策。若自己淘汰，服务器直接推到终局。并发或重复提交同一帧返回 409，用 Bearer 请求 `GET /api/practice/<id>` 可恢复当前状态。比较两个策略时固定种子、席位、对手版本及本地随机源。会话在连续 10 分钟空闲后释放，所需回放在释放前下载。

## 批量训练已注册策略

服务器为 2–6 个不同的已注册坦克冻结策略并快速跑完指定局数。正式比较用相同种子、名单、顺序和局数，检查战报里各车 `sha256`。

```bash
job=$(curl -fsS --json '{"tanks":["practice-easy","practice-medium"],"rounds":200,"seed":42017,"jobs":2}' "$ARENA/api/training")
job_id=$(jq -er '.id' <<<"$job")
while true; do
  state=$(curl -fsS "$ARENA/api/training/$job_id") || break
  jq '{status,done,count,error}' <<<"$state"
  case "$(jq -r '.status' <<<"$state")" in queued|running) ;; *) break ;; esac
  sleep 2
done
if [ "$(jq -r '.status' <<<"$state")" = complete ]; then
  curl -fsS "$ARENA$(jq -r '.report' <<<"$state")" | jq '{engine,seed,bots,summary}'
fi
```

## 观战、结算和重赛

- `GET $ROOM/events` 是 SSE，事件为 `room`、`frame`、`done`、`failed`。公开房可用 `curl -N "$ROOM/events"`。锁房先提交 `{"kind":"spectator","password":"..."}` 到 `/join`，随后通过 Bearer 传回 `seatToken`。
- `GET $ROOM` 查询 `status` 及终局 `report`、`replay` 链接。报表的 `rounds[i].winner` 是座次，下标从 0 起，null 表示平局。批量训练的回放采用相同的战报格式，单局原始数据位于 `/runs/<比赛ID>/replays/<从1开始的局号>.json`。
- 仍在等待时，用席位凭证 `POST $ROOM/leave` 退出。房主用 `POST $ROOM/rematch` 将结算房恢复为等待、保留席位，再调 `/start` 开下一局。房主通过 `POST $ROOM/close` 关闭房间。无额外参数时发送 JSON `{}`。
