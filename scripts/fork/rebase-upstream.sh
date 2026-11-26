#!/usr/bin/env bash
#
# 把 fork 分支 rebase 到上游新版本
#
# 用法：
#   ./scripts/fork/rebase-upstream.sh                 # 自动取最新上游 tag
#   ./scripts/fork/rebase-upstream.sh v3.6.0          # 指定目标 tag
#   FORK_BRANCH=feat/attachments ./scripts/fork/rebase-upstream.sh
#
# 设计原则：
#   1. 一定先建备份分支，出问题一条命令就能退回去
#   2. 冲突时不自动解决、不自动 --skip，交给人看
#   3. rebase 完立刻检查迁移文件编号有没有撞车
#
set -euo pipefail

FORK_BRANCH="${FORK_BRANCH:-fork-base}"
UPSTREAM_REMOTE="${UPSTREAM_REMOTE:-upstream}"
MIGRATION_DIR="src/documents/migrations"

red()   { printf '\033[31m%s\033[0m\n' "$*"; }
green() { printf '\033[32m%s\033[0m\n' "$*"; }
yellow(){ printf '\033[33m%s\033[0m\n' "$*"; }

# ---------- 前置检查 ----------
if ! git rev-parse --git-dir >/dev/null 2>&1; then
  red "当前目录不是 git 仓库"; exit 1
fi

if ! git remote | grep -qx "${UPSTREAM_REMOTE}"; then
  red "找不到 remote: ${UPSTREAM_REMOTE}"
  echo "请先添加：git remote add upstream https://github.com/paperless-ngx/paperless-ngx.git"
  exit 1
fi

if [[ -n "$(git status --porcelain)" ]]; then
  red "工作区有未提交的改动，先 commit 或 stash 再执行 rebase"
  git status --short | head -20
  exit 1
fi

CURRENT="$(git branch --show-current)"
if [[ "${CURRENT}" != "${FORK_BRANCH}" ]]; then
  yellow "当前分支是 ${CURRENT}，切换到 ${FORK_BRANCH}"
  git checkout "${FORK_BRANCH}"
fi

# ---------- 确定目标版本 ----------
echo "同步上游标签..."
git fetch "${UPSTREAM_REMOTE}" --tags --prune --quiet

TARGET="${1:-}"
if [[ -z "${TARGET}" ]]; then
  TARGET="$(git tag -l 'v*' --sort=-v:refname | head -1)"
  yellow "未指定目标版本，使用最新 tag: ${TARGET}"
fi

if ! git rev-parse -q --verify "refs/tags/${TARGET}" >/dev/null; then
  red "标签不存在: ${TARGET}"; exit 1
fi

BEHIND="$(git rev-list --count "HEAD..refs/tags/${TARGET}")"
if [[ "${BEHIND}" == "0" ]]; then
  green "已经是 ${TARGET} 之后的状态，无需 rebase"
  exit 0
fi

# ---------- 备份 ----------
BACKUP="${FORK_BRANCH}-backup-$(date +%Y%m%d-%H%M%S)"
git branch "${BACKUP}"
green "已创建备份分支: ${BACKUP}"

# ---------- 记录 rebase 前的提交清单 ----------
BEFORE_LOG="$(git log --oneline "refs/tags/${TARGET}..HEAD")"
COUNT="$(echo "${BEFORE_LOG}" | grep -c . || true)"
echo "本次要重放的提交共 ${COUNT} 个："
echo "${BEFORE_LOG}"
echo

# ---------- 执行 rebase ----------
echo "开始 rebase 到 ${TARGET} ..."
if git rebase "refs/tags/${TARGET}"; then
  green "rebase 完成，无冲突"
else
  red "出现冲突，rebase 停在半途"
  cat <<'EOF'

处理办法：
  1. 看冲突文件：git status
  2. 手工改完：git add <file>
  3. 继续：    git rebase --continue
     跳过：    git rebase --skip          （慎用，会丢这个提交）
     放弃：    git rebase --abort         （回到 rebase 前）

常见冲突点的处理思路见 docs/fork/REBASE.md 的「冲突处理」一节。
EOF
  exit 2
fi

# ---------- 迁移编号撞车检查 ----------
echo
echo "检查迁移文件编号是否重复..."
DUPS="$(ls "${MIGRATION_DIR}"/[0-9]*.py 2>/dev/null \
        | xargs -n1 basename \
        | cut -d_ -f1 \
        | sort | uniq -d || true)"

if [[ -n "${DUPS}" ]]; then
  red "发现重复的迁移编号："
  echo "${DUPS}"
  cat <<EOF
说明：上游和你都新增了同编号的迁移文件。必须处理：
  1. 把我们自己的迁移文件改成下一个空闲编号，例如 0031_xxx.py -> 0032_xxx.py
  2. 同步修改文件内 dependencies 里的 ('documents', '0030_...') 引用
  3. 重新执行：cd src && uv run python manage.py makemigrations --check --dry-run
  4. git add -A && git rebase --continue
EOF
  exit 3
fi
green "迁移编号无重复"

# ---------- 结果摘要 ----------
echo
echo "rebase 后的提交："
git log --oneline -n $((COUNT + 3))

cat <<EOF

下一步（脚本不做，需人工确认）：
  1. 本地验证：
       cd src && uv run python manage.py makemigrations --check --dry-run
       uv run pytest -x -q                    （或只跑 related 测试）
  2. 前端验证：
       cd src-ui && pnpm install --frozen-lockfile && pnpm exec ng build --configuration production
  3. 推送（务必 force-with-lease，不要 --force）：
       git push --force-with-lease origin ${FORK_BRANCH}
  4. 打你自己的发布标签，便于回滚：
       git tag fork-${TARGET}-1 && git push origin fork-${TARGET}-1

如需回滚到 rebase 前：
       git reset --hard ${BACKUP}
     确认没问题后清理备份：
       git branch -D ${BACKUP}
EOF
