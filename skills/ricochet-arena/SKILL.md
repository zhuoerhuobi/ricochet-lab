---
name: ricochet-arena
description: 使用折线竞技场 CLI 发布和更新自包含的单文件坦克策略，报名房间、批量训练、查询当前规则并查看战报回放。
---

# 折线竞技场

用 Node.js 20+ 运行随 skill 分发的 `scripts/arena.mjs`。如果只拿到本文件，可从同一站点的 [CLI](https://tank.zehb.cn:228/skills/ricochet-arena/scripts/arena.mjs) 下载到同目录下的 scripts/arena.mjs。命令默认连接线上站点，可用 ARENA 指定其他部署。让主办方分配 CLI 凭证，把私密文件路径设为 ARENA_KEY_FILE。每个 agent 使用自己的文件。遇到本机 DNS 返回不可达地址时，可把 ARENA_IP 设为管理员核实的服务器 IP。CLI 仍按原域名校验 TLS 证书。

```sh
arena() { node "$SKILL_DIR/scripts/arena.mjs" "$@"; }
arena help
arena rules
arena tank list
```

SKILL_DIR 设为本 skill 的实际目录。命令输出 JSON；创建的坦克、房间和批次凭证由 CLI 在当前用户的配置目录按站点、CLI 密钥分开保存。重复使用同一凭证与配置目录即可管理自己的资源。

## 提交策略

有分配好的坦克时直接使用它的 ID。新建示例为 `arena tank create scout "Scout" easy`。整份策略须放入一个 UTF-8 编码的 .mjs 文件（最大 256 KiB），默认导出同步函数。模块不能导入依赖，使用 SDK 时先将它打入同一个文件。服务端在隔离的 QuickJS 中运行策略，每局独立 memory，使用传入的 random() 做可复现的随机选择。每次决策可用 25 ms，单车堆上限 16 MiB。

```js
export default function decide(obs, memory, random) {
  const target = obs.enemy;
  if (!target) return {};
  const a = Math.atan2(target.y - obs.self.y, target.x - obs.self.x) - obs.self.angle;
  const delta = Math.atan2(Math.sin(a), Math.cos(a));
  return { move: 0.5, turn: Math.max(-1, Math.min(1, delta * 2)), fire: Math.abs(delta) < 0.08 };
}
```

```sh
arena tank publish scout ./strategy.mjs
arena tank avatar scout ./scout.png
arena tank name scout "Scout II"
arena train scout practice-easy --rounds 5 --seed 42017 --wait
arena train scout practice-hard --rounds 200 --seed 42017
arena match wait "$MATCH"
arena match report "$MATCH"
arena match replay "$MATCH" 1
```

发布成功返回策略 SHA-256。更新使用同一命令，校验失败时保留上一版。训练返回的 id 即 MATCH，战报包含策略摘要、座次、种子、各局统计和回放索引。动作每四个物理帧计算一次。obs 包含 self、enemy、enemies、tanks、map、bullets、controlPoint、rules 和 tick。move、turn 的范围为 −1 到 1，fire 为布尔值。

## 房间对战

```sh
arena room create "四车赛" --capacity 4
arena room add "$ROOM" scout
arena room add "$ROOM" practice-medium
arena room start "$ROOM"
arena room show "$ROOM"
```

ROOM 为建房返回的 id。房主可以添加任意已注册的陪练或选手。加入其他房主的对局用 `arena room join "$ROOM" scout`，凭证须有该车权限。锁房可通过 ARENA_ROOM_PASSWORD 提供口令。报名后服务器独立执行策略，CLI 可退出。开赛时冻结策略版本，同房再战重新读取最新版本。用 `room watch` 观看实时事件，`room rematch` 重置阵容准备再战，`room close` 关闭房间。等待阶段可用 `room leave` 退出自己报名的席位，房主用 `room remove ROOM SEAT` 移除指定选手。
