# Fork 维护手册

本目录是**我们自己的**维护文档，上游没有这些文件，因此 rebase 永远不会冲突。
`docs/` 下的其余内容属于上游，不要动。

## 分支模型

```
upstream/main  ──────────●──────────●──────────●──►   （只读，永不提交）
                          \          \          \
v3.5.1                     ●          │          │
                            \         │          │
fork-base  ●───●───●─────────●─────────●─────────●──►  工具链（CI/脚本/文档）+ 功能
                ↑ rebase 到最新 tag      ↑
feat/xxx       ●───●                     ●───●          单个功能，从 fork-base 拉出
```

三条规矩：

1. **`main` 一行都不改**，只用来对齐上游。你的改动永远不在 main 上。
2. **`fork-base` 是唯一长期分支**，CI、脚本、文档和功能都在这条线上。只有一个 rebase 面，成本最低。
3. **功能开 `feat/*` 分支**从 `fork-base` 拉出，做完 rebase 回 `fork-base`（或直接合入）。功能分支上的提交要少而整，理想是 3~5 个。

## 一次性初始化（每台开发机 / 每个新 fork 只做一次）

### 1. 在 GitHub 上建 fork

因为没有安装 `gh`，直接网页操作：打开 https://github.com/paperless-ngx/paperless-ngx → 右上角 **Fork** → 选自己的账号 → **取消勾选 "Copy the main branch only"**（要拿全部分支和 tag）。

或者装 `gh` 后用一条命令：

```bash
winget install GitHub.cli
gh auth login
gh repo fork paperless-ngx/paperless-ngx --clone=false
```

### 2. 配置双 remote

```bash
cd paperless-ngx
git remote rename origin upstream                                  # 原名改成 upstream
git remote add origin https://github.com/<你的用户名>/paperless-ngx.git
git remote -v                                                      # 确认两条都在
```

之后：`git fetch upstream` 拉上游，`git push origin` 推自己的。

### 3. 启用 Actions，并关掉上游那 14 个

Fork 默认 Actions 是关闭的。打开仓库 **Actions** 标签页，点 "I understand my workflows, go ahead and enable them"。

**这一步很关键**：上游带了 14 个 workflow，不关掉的话每次 push 都会跑 4 个 Python 版本矩阵、CodeQL、issue bot，既烧免费额度又会因为缺 secret（Codecov 等）一直报红。

装好 `gh` 后一条命令批量关：

```bash
for f in ci-backend ci-docker ci-docs ci-frontend ci-lint ci-release \
         ci-static-analysis cleanup-tags codeql-analysis crowdin \
         issue-bot pr-bot project-actions repo-maintenance translate-strings; do
  gh workflow disable "$f.yml" -R <你的用户名>/paperless-ngx 2>/dev/null
done
gh workflow enable fork-ci.yml -R <你的用户名>/paperless-ngx
```

没有 `gh` 就在 Actions 页面左侧逐个点进去 → 右上角 **⋯** → **Disable workflow**。要关的清单：

| 必须关 | 原因 |
|---|---|
| `ci-backend` / `ci-frontend` / `ci-lint` / `ci-docker` / `ci-static-analysis` | 重复劳动，fork-ci 已覆盖核心部分 |
| `codeql-analysis` | 额度消耗大，个人 fork 不需要 |
| `ci-release` / `cleanup-tags` / `repo-maintenance` / `project-actions` | 面向上游仓库的自动化，fork 里会乱动 |
| `issue-bot` / `pr-bot` / `crowdin` / `translate-strings` / `ci-docs` | 与上游协作流程绑定，fork 里无意义 |

**保留不动的**：`fork-ci.yml`（我们自己写的）。

### 4. 保护 fork-base 分支

仓库 Settings → Branches → Add branch protection rule：

- Branch name pattern：`fork-base`
- 勾选 **Require status checks to pass**，选 `Fork CI Gate`
- 勾选 **Require linear history**

这样 rebase 完如果 CI 没过，推不上主线，等于强制了验证环节。

## 日常命令速查

```bash
# 看上游有没有新版本
git fetch upstream --tags && git tag -l 'v*' --sort=-v:refname | head -5

# 一条命令完成 rebase（自动备份、自动查迁移编号撞车）
./scripts/fork/rebase-upstream.sh

# 开新功能分支
git checkout -b feat/attachments fork-base

# 看我们相对上游改了什么
git diff --stat v3.5.1..fork-base

# 打自己的发布标签（务必带 fork- 前缀，避免和上游 tag 冲突）
git tag fork-v3.5.1-1 && git push origin fork-v3.5.1-1
```

## 文件索引

| 文件 | 用途 |
|---|---|
| `.github/workflows/fork-ci.yml` | 我们自己的 CI：迁移检查 / 后端测试 / 前端构建 / 镜像构建 |
| `scripts/fork/rebase-upstream.sh` | 一键 rebase，含备份与冲突检查 |
| `docs/fork/REBASE.md` | rebase 详细流程、冲突处理、验证清单、回滚 |
| `docs/fork/ATTACHMENTS-DESIGN.md` | 多附件功能的设计方案 |
