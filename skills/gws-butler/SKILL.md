---
name: gws-butler
description: Butler 的 Google Workspace 实战命令模板（Gmail + Calendar + Workflow），优先复用 life-automation 现有 token。
metadata:
  {
    "openclaw":
      { "emoji": "📮", "category": "productivity", "requires": { "bins": ["gws", "python3"] } },
  }
---

# gws Butler Playbook

用于 Butler 在 life-automation 中执行 Gmail / Calendar 相关操作。

## 前置

- 本地项目根目录：`/Users/huashan/Documents/AI for Life/life-automation`
- token bridge：`core/scripts/gws_with_token.py`
- Gmail token：`core/config/token.pickle`
- Calendar token：`core/config/calendar_token.pickle`

## 读操作（推荐优先）

### 1) 收件箱未读摘要（Gmail）

```bash
python "/Users/huashan/Documents/AI for Life/life-automation/core/scripts/gws_with_token.py" --source gmail -- \
  gmail users messages list --params '{"userId":"me","q":"in:inbox is:unread","maxResults":20}' --format json
```

### 2) 拉取单封邮件详情（Gmail）

```bash
python "/Users/huashan/Documents/AI for Life/life-automation/core/scripts/gws_with_token.py" --source gmail -- \
  gmail users messages get --params '{"userId":"me","id":"<MSG_ID>","format":"full"}' --format json
```

### 3) 查看近期日历事件（Calendar）

```bash
python "/Users/huashan/Documents/AI for Life/life-automation/core/scripts/gws_with_token.py" --source calendar -- \
  calendar events list --params '{"calendarId":"primary","singleEvents":true,"orderBy":"startTime","maxResults":20}' --format json
```

## 写操作（执行前必须确认）

### 4) 归档一封邮件（移出 INBOX）

```bash
python "/Users/huashan/Documents/AI for Life/life-automation/core/scripts/gws_with_token.py" --source gmail -- \
  gmail users messages modify --params '{"userId":"me","id":"<MSG_ID>"}' \
  --json '{"removeLabelIds":["INBOX"]}' --format json
```

### 5) 创建日历事件

```bash
python "/Users/huashan/Documents/AI for Life/life-automation/core/scripts/gws_with_token.py" --source calendar -- \
  calendar events insert --params '{"calendarId":"primary"}' \
  --json '{"summary":"<TITLE>","start":{"dateTime":"2026-03-06T09:00:00+08:00"},"end":{"dateTime":"2026-03-06T09:30:00+08:00"}}' --format json
```

## Workflow 命令（需 gws 完整 OAuth）

以下命令跨服务（如 Gmail + Calendar + Tasks），需要先执行一次：

```bash
gws auth login
```

然后可直接用：

```bash
gws workflow +standup-report --format json
gws workflow +meeting-prep --format json
gws workflow +email-to-task --message-id <MSG_ID>
```

## 规则

- 任何写操作（modify/insert/update/delete）必须先向用户确认。
- 默认先做读操作，写操作只在用户明确同意后执行。
- 当 `workflow` 报 scope 不足时，回退到单服务命令（gmail/calendar）分别执行。
