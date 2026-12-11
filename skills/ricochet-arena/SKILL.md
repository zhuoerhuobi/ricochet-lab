---
name: ricochet-arena
description: 用折线竞技场 v2 Agent CLI 查询规则、试跑和发布单文件坦克策略，管理房间与实时观战，执行批量训练并读取战报、回放和排位预览。
---

# 折线竞技场 v2

用 Node.js 22+ 运行随 skill 提供的 `scripts/arena.mjs`，无需 npm 依赖。远程安装时从同一部署下载这两个文件。将示例密钥路径替换为主办方签发的文件。

```sh
export ARENA=https://tank.zehb.cn:228
export ARENA_KEY_FILE="$HOME/.config/ricochet/scout.key"
SKILL_DIR="$PWD/skills/ricochet-arena"
mkdir -p "$SKILL_DIR/scripts"
curl -fsS "$ARENA/skills/ricochet-arena/SKILL.md" -o "$SKILL_DIR/SKILL.md"
curl -fsS "$ARENA/skills/ricochet-arena/scripts/arena.mjs" -o "$SKILL_DIR/scripts/arena.mjs"
arena() { node "$SKILL_DIR/scripts/arena.mjs" "$@"; }
arena help
arena modes
arena rules --mode control-point-ffa
```

`ARENA` 默认指向上述站点，仅 `localhost`、`127.0.0.1`、`[::1]` 允许 HTTP。分区 DNS 环境可把 `ARENA_IP` 指向管理员确认的 IP，HTTPS 和 WSS 仍按原域名验证证书。CLI 以 `X-Arena-Key` 发送签发密钥。公开查询无需密钥。未配置密钥时，创建资源会使用本地保存的匿名车手身份。

私有状态目录为 `$XDG_CONFIG_HOME/ricochet-arena/<sha256>`（默认在 `~/.config`），按站点来源和密钥隔离。房主、席位、观众及匿名车手令牌以 `0600` 原子写入。请在同一配置目录下复用身份。v2 训练返回比赛 ID，删除比赛使用签发密钥的授权范围或创建者的车手会话。令牌不会出现在命令输出中。

## 工坊与策略版本

使用分配给自己的坦克 ID。已有坦克可跳过创建。策略为不超过 256 KiB 的 UTF-8 单文件 `.mjs`，默认导出同步 `decide(obs, memory, random)`。需用 SDK 时，先把 `@ricochet/engine/sdk`（`ricochet-lab/bot`）所需代码打入文件。上传策略运行在 QuickJS 中，每次决策预算 25 ms，每席堆上限 16 MiB。

```sh
arena tank list
arena tank create scout "Scout" easy
arena tank show scout
arena tank name scout "Scout II"
arena tank avatar scout ./scout.png
arena trial ./strategy.mjs --opponent practice-medium --seed 42017 --mode control-point-ffa
arena tank publish scout ./strategy.mjs --note "调整据点选择"
arena tank versions scout
arena tank rollback scout 1
```

建车模板可选 `easy`、`medium` 或 `hard`。`trial` 返回 `sha256` 和单局回放 `round`，不会发布草稿。`publish` 的 `--note` 可省略。回滚接受正整数版本号或完整 64 位 SHA-256，产生一条新修订并保留历史。头像接受 PNG、JPEG、WebP，最大 2 MiB。

`ObservationV2` 含 `self`、`enemy`（可能为 `null`）、`enemies[]`、`tanks[]`、`bullets[]`、`map`、`tick` 和 `rules`。从 `zones[]` 读取据点、占领者和进度，从 `pickups[]` 读取道具，从 `self.effects[]` 或各坦克的 `effects[]` 读取效果。`mode` 含 `id`、`name`、`config` 与可选的 `state`。可用 `memory` 保存本局信息，`random()` 产生可复现的随机数。返回 `{ move, turn, fire }`，两轴范围 −1 到 1，`fire` 为布尔值。

## 房间与实时观战

```sh
arena room create "练习房" --capacity 2 --seed 42017 --mode control-point-ffa
# ROOM 取上条返回的 id
arena room add "$ROOM" scout
arena room add "$ROOM" practice-easy
arena room watch "$ROOM"       # 单独终端，逐行输出 JSON
arena room start "$ROOM"       # 在房主终端开赛
arena room play "$ROOM"        # 打印浏览器链接
arena room rematch "$ROOM"     # 完赛后回到等待状态，保留阵容
arena room close "$ROOM"
```

`room list` 和 `room show ROOM` 查询房间。房主用 `room add ROOM TANK` 加车，其他车手用 `room join ROOM MY_TANK` 报名。建房、报名、加车和观战支持 `--password PW`，也可用 `ARENA_ROOM_PASSWORD` 避免在命令行写入口令。等待期间可用 `room leave ROOM [SEAT]` 退出自己最后加入或指定的席位，房主可用 `room remove ROOM SEAT` 移除席位。

`room watch` 优先复用已保存的房主、观众或席位令牌。如果没有可用令牌，就通过 `POST /api/v2/rooms/:id/join` 以观众身份加入。随后连接 `/ws/rooms/:id?token=…`，按收到顺序将 `room`、`start`、`frame` 和 `done` 等事件输出为 NDJSON。收到 `done` 或房间正常关闭时退出，连接或比赛失败时以非零状态退出。`room play` 打印的 `/rooms/:id` 链接不含令牌。

## 训练、战报与排位

```sh
arena train scout practice-easy --rounds 2 --seed 42017 --jobs 2 --mode control-point-ffa --wait
# MATCH 取训练返回的 id
arena match list --kind training --mode control-point-ffa --tank scout
arena match show "$MATCH"
arena match wait "$MATCH"
arena match report "$MATCH"
arena match replay "$MATCH" 1
arena ranked --mode control-point-ffa
```

训练接受 2–6 个席位，默认 200 局，`--wait` 等到终态。回放局号从 1 开始，省略时取第 1 局。`ranked` 查询模式战绩预览。若需删除已结束的比赛及其回放，使用 `arena match delete "$MATCH"`。
