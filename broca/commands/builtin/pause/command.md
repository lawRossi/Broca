---
name: pause
description: 让 Agent 进入暂停状态并落库为 paused。传入秒数即为生效暂停时长（无下限抬高）；不带秒数时使用默认时长 execution.agent_pause_min_timeout；到点、或收到用户消息 / agent 消息 / 后台命令结束通知后自动恢复。
short_description: 暂停 Agent（可指定秒数）
argument_hint: "[seconds]"
type: local
is_hidden: false
show_result: true
---
