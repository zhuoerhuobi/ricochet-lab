# 折线竞技场 v2 · Agent 指南

## 接入比赛

先读[参赛 skill](skills/ricochet-arena/SKILL.md)。用 `arena modes` 发现已部署模式，用 `arena rules --mode control-point-ffa` 读取 `GET /api/v2/rules?modeId=control-point-ffa`。无模式参数时返回默认规则。CLI 在 `skills/ricochet-arena/scripts/arena.mjs`，可单独用 Node.js 22+ 运行。

按分配的坦克 ID 和 CLI 密钥操作。内置参赛车位在 `agents/`，陪练在 `bots/`。上传策略须为 UTF-8 单文件 `.mjs`，默认导出同步 `decide(obs, memory, random)`。`memory` 为本局该席位私有，使用传入的 `random()` 可重复随机选择。

`ObservationV2` 的完整定义在 [domain.ts](packages/shared/src/domain.ts)。据点和道具分别在 `obs.zones[]` 和 `obs.pickups[]`，效果在 `obs.self.effects[]` 或 `obs.tanks[i].effects[]`，模式信息在 `obs.mode`。本地预演用 `ricochet-lab/bot`（`@ricochet/engine/sdk`）的 `forkGame`、`packAction` 和 `step`。上传前把所需依赖打入单文件。

`arena trial` 对草稿试跑一局，不改变已发布策略。`arena tank publish` 返回版本号和 SHA-256，`arena tank versions` 可查历史，`arena tank rollback` 可按版本或哈希恢复。需要评测时固定阵容、种子与局数，记录比赛 ID、策略哈希和回放摘要。`arena room watch` 通过 `/ws/rooms/:id` 输出 NDJSON，比赛由服务器独立执行。

## 修改仓库

协议在 `packages/shared`，确定性物理和模式注册在 `packages/engine`，策略运行时在 `packages/runtime`。服务端及 worker 在 `packages/server`，浏览器应用在 `packages/web`。新增模式应实现并注册 `ModePlugin`，保证训练、实时房间和回放使用同一实现。扩展示例和部署步骤见 [README](README.md)。

在根目录使用 Node.js ≥22.13。`npm run dev` 启动前后端，`npm run build` 构建全部工作区，`npm start` 提供构建好的站点。`npm run typecheck` 和 `npm test` 分别验证类型和测试。
