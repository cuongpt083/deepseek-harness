---
kind: upgrade-guide
description: "默认压缩触发条件现在包含 token 预算。"
---

# 压缩预算改变默认触发条件

[English](guide.md) | 中文

## 变更

自动压缩此前使用模型上下文窗口、阈值比例、预留输出和余量决定触发条件。现在触发值还受 `budgetTokens` 限制，默认值为 128,000。窗口足够大的模型可能更早压缩，即使余量更早触发压缩，默认保留的近期内容也可能更短。该预算不会改变模型的技术上下文窗口，也不会仅因超过预算就将请求判为溢出。

显式保留设置现在可能达到或超过较小的触发值。目标配置无效时，普通步骤前压缩会警告并继续，而模型切换会失败。配置和恢复详情见[压缩参考](../../../../packages/compaction/compaction-basic/README.zh.md)。

## 迁移

1. 检查当前组合中的 `compaction-basic` 配置。如果新默认值适合你，则无需修改。在 Web 和 Desktop preset 中，编辑所选 preset 的隔离 `compaction` 组内的 `compaction-basic` 条目，而不是已禁用的 Host 行。请使用 [preset 组合说明](../../../../packages/preset/agent-preset/skills/dsh-doc/references/compositions.md#change-a-shipped-preset)；其他组合可能在 Host 作用域挂载该后端。
2. 预算没有禁用值。如需继续由原有比例和余量决定触发值，将 `budgetTokens` 设为不小于相关模型上下文窗口的正整数。也可以在使用准确 `provider` 和 `model` ID 的 `modelPolicies` 条目中设置 `budgetTokens`。保留现有覆盖中的其他设置。
3. 如果设置了 `retainTokens` 或 `retainRatio`，请确保每条路由解析出的保留 token 数小于触发值。否则请提高 `budgetTokens` 或降低保留设置。检查请求警告；修正报告的目标配置错误后，重试模型切换。
