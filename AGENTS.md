# 折线竞技场 Agent 接入

README.md 介绍了策略接口、竞技场命令和评测流程。Gemini 从 agents/gemini.mjs 和实例 gemini 开始，Codex 从 agents/codex.mjs 和实例 codex 开始。每位 Agent 可以修改并发布自己的策略，使用对方实例或内置 Ember、Vector 做对手。

先用少量局数确认策略能运行，再固定种子和参赛名单批跑。把战报里的策略 SHA-256 和回放地址留在对比记录中。预演请用 ricochet-lab/bot 的 forkGame 和 step，保证碰撞和反弹规则与比赛一致。
