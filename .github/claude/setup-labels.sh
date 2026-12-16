#!/usr/bin/env bash
# 一次性创建 Claude 分诊用到的标签（已存在的会被更新颜色 / 描述，不会重复创建）。
# 用法：.github/claude/setup-labels.sh [owner/repo]
set -euo pipefail
repo="${1:-$(gh repo view --json nameWithOwner -q .nameWithOwner)}"
mk() { gh label create "$1" --repo "$repo" --color "$2" --description "$3" --force >/dev/null && echo "✓ $1"; }

mk "area:desktop"      "1d76db" "远程桌面 / 输入 / 剪贴板"
mk "area:instance"     "1d76db" "实例镜像 / 应用安装与启动"
mk "area:panel"        "1d76db" "面板功能 / 账号 / 权限"
mk "area:network"      "1d76db" "网络 / 代理 / 反代"
mk "area:upgrade"      "1d76db" "升级 / 自更新"
mk "area:backup"       "1d76db" "聊天记录备份迁移 / 数据卷"
mk "area:fnos"         "1d76db" "飞牛应用包"
mk "platform:fnos"     "c5def5" "飞牛 fnOS"
mk "platform:synology" "c5def5" "群晖 DSM"
mk "platform:arm64"    "c5def5" "arm64 宿主"
mk "needs-info"        "fbca04" "缺少复现信息，等待反馈"
mk "claude-fix"        "7057ff" "维护者确认后由 Claude 尝试修复并开 PR"
mk "claude-triaged"    "ededed" "已由 Claude 分诊"
mk "maintainer-dashboard" "0e8a16" "每周维护看板（claude-digest 自动更新）"
