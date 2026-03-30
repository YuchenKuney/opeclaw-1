---
description: 从官方仓库更新 OpenClaw 到本地的完整流程
---

# OpenClaw 更新流程

// turbo-all

## 为什么版本会不一致？

`git merge upstream/main` 只更新了源码中的 `package.json` 版本号，但 Gateway daemon 的 LaunchAgent plist 中的 `OPENCLAW_SERVICE_VERSION` 是由 `daemon install` 命令写入的。如果只做 merge 不做 `daemon install --force`，plist 仍保留旧版本号，导致版本不一致。

## 完整更新步骤

```bash
cd "/Users/huashan/Documents/AI for Life/life-automation/00-openclaw"

# 1. 拉取官方更新
git fetch upstream
git merge upstream/main --no-edit

# 2. 安装依赖 (新增/更新的包)
pnpm install

# 3. 构建
pnpm build

# 4. 构建 Control UI (避免 "Control UI assets not found" 警告)
pnpm ui:build

# 5. 重装 daemon (更新 plist 中的 SERVICE_VERSION)
node openclaw.mjs daemon install --force --runtime node

# 6. 重启 gateway
node openclaw.mjs daemon restart
```

## 更新后检查清单

```bash
# 版本一致性
node -e "console.log(require('./package.json').version)"
plutil -p ~/Library/LaunchAgents/ai.openclaw.gateway.plist | grep SERVICE_VERSION

# 插件加载
grep -i "plugin" ~/.openclaw/logs/gateway.err.log | tail -5

# Gateway 运行状态
ps aux | grep openclaw-gateway | grep -v grep

# 启动错误
tail -20 ~/.openclaw/logs/gateway.err.log
```

## 注意事项

- **不要修改 `src/` 下的源码文件** — 更新时会被覆盖。自定义功能通过插件实现，放在 `.openclaw/extensions/` 或通过 `plugins.load.paths` 配置
- **`daemon install --force` 是关键步骤** — 它更新 LaunchAgent plist 中的版本号和路径，缺少此步会导致版本不一致
- **`pnpm ui:build`** — Control UI 资源不包含在 git 中，每次更新后需要重新构建
