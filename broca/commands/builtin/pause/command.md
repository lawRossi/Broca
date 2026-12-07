---
name: pause
description: 让 Agent 进入暂停状态并落库为 paused。暂停时长不短于全局下限 execution.agent_pause_min_timeout（传入秒数只能往上抬）；到点、或收到用户消息 / agent 消息 / 后台命令结束通知后自动恢复。
short_description: 暂停 Agent（可指定秒数）
argument_hint: "[seconds]"
type: local
is_hidden: false
show_result: true
---
