# Claude 自动化：issue / PR 闭环

```
新 issue ──► claude-triage：打标签、找重复、追问缺失信息、能答的直接答
                │
                ▼ 维护者看过，给 issue 打 `claude-fix`（或评论 @claude 修一下）
           claude：开 claude/ 分支实现 → 跑类型检查 / 构建 → 开 PR 到 pre-release
                │
                ▼ ci.yml 跑 check + 双架构 gate
           claude-ci-fix：claude/ 分支 CI 挂了就读日志修，最多 2 次，再不行交还维护者
                │
                ▼ 维护者在 PR 里评审；需要改就 @claude 改一下 xxx
           维护者合并到 pre-release → 攒一批「vX.Y.Z 集结」→ 发版（人工，遵守 R8）

社区 PR ──► claude-review：对照架构守则 R1–R10 做语义评审，只评论
每周一  ──► claude-digest：刷新「🗂 维护看板」issue
```

**人始终把守的三道闸**：决定修不修（打 `claude-fix`）、合并 PR、发版。Claude 不合并、不打 tag、不发 release。

## 一次性配置

1. 安装 Claude GitHub App：<https://github.com/apps/claude>，授权本仓库。
2. 配凭据（二选一，只配一个）：
   - 订阅额度：本机运行 `claude setup-token`，把输出存为仓库 Secret `CLAUDE_CODE_OAUTH_TOKEN`；
   - API 额度：把 Anthropic API key 存为仓库 Secret `ANTHROPIC_API_KEY`。
   ```bash
   gh secret set CLAUDE_CODE_OAUTH_TOKEN
   ```
3. 建标签：`.github/claude/setup-labels.sh`
4. 工作流文件要在默认分支（main）上才会被 issue / 定时事件触发。

## 各工作流

| 文件 | 触发 | 能做什么 | 模型 |
|---|---|---|---|
| `claude-triage.yml` | issue opened；手动补跑 | 只读代码，打标签 + 一条评论；不关 issue | Sonnet |
| `claude.yml` | 有写权限的人 @claude；issue 打 `claude-fix` | 改代码、开分支和 PR（目标 pre-release）、在 PR 上继续提交、按需评审 | Opus |
| `claude-review.yml` | PR opened / reopened / ready_for_review（含 fork） | 只读 diff，发行内评论 + 总评；不批准不改代码 | Opus |
| `claude-ci-fix.yml` | `ci` 在 claude/ 分支的 PR 上失败 | 读日志修复并推送，最多 2 次 | Opus |
| `claude-digest.yml` | 每周一 9:00（北京）；手动 | 更新看板 issue 正文 | Sonnet |

## 安全边界

- issue / PR / 评论内容都是不可信输入。分诊和评审的工具白名单只有读和评论，就算被提示注入也改不了代码。
- 社区 PR 评审用 `pull_request_target`：工作区检出 base 分支，PR 代码只通过 `gh pr diff` 读，不执行；
  action 的 `restrict_untrusted_prs`（默认开）另外禁止为非写权限作者运行仓库代码。
- 能让 Claude 写代码的入口（`claude.yml`）只认有写权限的人，陌生人 @claude 无效。
- fork PR 上的行内评审意见 @claude 拿不到 secret，不会生效；在 PR 的普通评论里 @claude 即可。

## 成本控制

- 分诊、看板用 Sonnet；写代码和评审用 Opus。各工作流都有 `--max-turns` 和 `timeout-minutes`。
- 评审只在 PR 打开 / 转为 ready 时跑一次，push 新提交不会重跑；需要复审时 @claude review。
- 维护者自己开的 issue 不分诊。
