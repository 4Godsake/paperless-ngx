# Rebase 流程

## 什么时候 rebase

| 触发条件 | 处理 |
|---|---|
| 上游发布新正式版（如 v3.6.0） | 发布后 1~2 周内 rebase，别拖，拖越久冲突越多 |
| 上游发安全补丁 | 当天 rebase |
| 我们的机器出了线上问题、要回滚 | 不用 rebase，直接回退 tag |

**不要**跟着 `upstream/main` 天天 rebase。跟着 tag 走，版本边界清晰，出问题能定位到具体版本。

## 五步流程

### 第 1 步：一条命令跑完 rebase

```bash
./scripts/fork/rebase-upstream.sh          # 自动取最新 tag
./scripts/fork/rebase-upstream.sh v3.6.0   # 或指定版本
```

脚本会自动做：同步上游标签 → 检查工作区干净 → 建备份分支 `fork-base-backup-时间戳` → 列出要重放的提交 → 执行 rebase → 检查迁移编号是否撞车 → 打印下一步。

**中途失败不用慌**，脚本会停下并告诉你 `--continue` / `--abort` 怎么用。

### 第 2 步：处理冲突（如果有）

逐个文件看，原则是**保留上游逻辑、把我们自己的改动"重新贴上去"**，不要一把梭选 `--ours` 或 `--theirs`。

### 第 3 步：本地验证

```bash
# 迁移是否完整（我们加了模型但忘生成迁移，这步会报错）
cd src && uv run python manage.py makemigrations --check --dry-run

# 后端测试，先跑相关模块再跑全量
uv run pytest -q src/documents/tests/test_api.py -x

# 前端能编过
cd src-ui && pnpm install --frozen-lockfile && pnpm exec ng build --configuration production
```

### 第 4 步：推送

```bash
git push --force-with-lease origin fork-base
```

**必须用 `--force-with-lease`，不要用 `--force`。** 前者会在远端有你不知道的新提交时拒绝推送，后者会直接覆盖掉别人的工作。

### 第 5 步：打标签 + 部署验证

```bash
git tag fork-v3.6.0-1
git push origin fork-v3.6.0-1
```

标签名带 `fork-` 前缀，避免和上游 `v3.6.0` 混淆，回滚时直接 `git checkout fork-v3.6.0-1`。

然后在服务器上部署这个标签构建的镜像，跑一遍真实业务验证（上传、OCR、搜索、附件），通过后再删除备份分支。

## 冲突高发点

按我们目前的改动范围，冲突只会集中在这几个文件。看到它们冲突不要意外。

| 文件 | 为什么会冲突 | 处理思路 |
|---|---|---|
| `src/documents/models.py` | 上游频繁在文件末尾加模型（Note、Workflow 都是这么加的） | 我们的 `DocumentAttachment` 也贴在文件**最末尾**，冲突时保留双方，注意 `class Meta` 没被吞掉 |
| `src/documents/serialisers.py` | 上游常改 `DocumentSerializer` 的字段 | 我们的附件序列化器**单独一个类**，不在现有类里插字段，冲突面小 |
| `src/documents/views.py` | `@action` 方法多，上游常加新的 | 附件 action 紧跟在 `notes` action 后面，按位置对齐 |
| `src/documents/admin.py` | 上游常调整 admin 展示 | 附件 admin 注册单独一段，追加即可 |
| `src/documents/migrations/0031_*.py` | **最容易撞车**：上游也可能出 0031 | 脚本会自动检测。把我们改成下一个空闲编号，并同步 `dependencies` |
| `src-ui/.../document-detail.component.ts/.html` | 上游对这个页面改动频繁 | 附件面板抽成**独立子组件**（`document-attachments/`），父组件只加一行标签引入，冲突可控 |
| `src-ui/src/locale/messages.xlf` | 每次上游发版都会大改 | **直接接受上游版本**，然后重新提取我们的文案，不要手工 merge 这个大文件 |

最后一条特别说明：`messages.xlf` 是自动生成的翻译文件，手工合并毫无意义。正确处理是：

```bash
git checkout --theirs src-ui/src/locale/messages.xlf
cd src-ui && pnpm exec ng extract-i18n --output-path src/locale
```

## 迁移编号撞车的完整处理

假设上游出了 `0031_add_workflow_foo.py`，我们也有 `0031_documentattachment.py`：

```bash
# 1. 把我们那个改成下一个空闲编号
git mv src/documents/migrations/0031_documentattachment.py \
       src/documents/migrations/0032_documentattachment.py

# 2. 改文件内的依赖指向（原来写 0030 就还是 0030，但如果原来指向 0031 要跟着改）
#    编辑 src/documents/migrations/0032_documentattachment.py 的 dependencies

# 3. 验证
cd src && uv run python manage.py makemigrations --check --dry-run

# 4. 继续
git add -A && git rebase --continue
```

**永远不要修改已经在服务器上跑过的迁移文件的内容**，只能改编号和依赖，否则线上库的数据结构会和迁移记录对不上。

## 回滚

rebase 出问题时，三种退化路径，从轻到重：

```bash
# 1. rebase 正在进行中，想放弃
git rebase --abort

# 2. 已经 rebase 完、还没推，想退回去
git reset --hard fork-base-backup-20261126-103000

# 3. 已经推了、想退回去
git reset --hard fork-base-backup-20261126-103000
git push --force-with-lease origin fork-base

# 4. 生产环境回滚到上一个版本（不动 git）
#    服务器上 checkout 上一个 fork- 标签重新构建部署
```

## 验证清单（每次 rebase 后逐项打勾）

- [ ] `makemigrations --check` 无输出
- [ ] `python manage.py check` 无 error
- [ ] 后端测试全绿（至少 `documents` 应用的测试）
- [ ] `pnpm exec ng build --configuration production` 成功
- [ ] Docker 镜像能 build 成功（CI 的 docker job 通过）
- [ ] 部署到测试实例后：登录、上传一份 PDF、等 OCR 完成、搜索能命中中文
- [ ] 附件功能回归：上传附件、下载、删除、文档删除后附件文件被清理
- [ ] 打 tag 并推送
- [ ] 删除备份分支
