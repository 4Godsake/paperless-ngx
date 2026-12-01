# 升级流程（fork 自有镜像）

## 为什么需要这一步

之前附件功能是**直接改容器里的文件**实现的。这种方式有两个致命问题：

1. 容器一旦 recreate（`docker compose up`、换镜像、重启策略变更）改动全部消失
2. 上游发新版本时 `docker compose pull` 必然清零

所以要让「只跟上游走」成立，必须把改动固化成**自己的镜像**。

## 一次性初始化

```bash
mkdir -p /opt/paperless/fork-build
# 把 docker/fork/Dockerfile 复制成 /opt/paperless/fork-build/Dockerfile
# 把 docker/fork/docker-compose.override.yml 复制到 /opt/paperless/docker-compose.override.yml
# 下载中文语言包（约 2.4MB）
curl -L https://github.com/tesseract-ocr/tessdata_fast/raw/main/chi_sim.traineddata \
  -o /opt/paperless/fork-build/chi_sim.traineddata
```

## 准备构建上下文

关键点：**前后端产物都要是"当前分支编译出来的"**，不能复用旧目录。

```bash
set -e
CTX=/opt/paperless/fork-build
REPO=/tmp/pnx/front/ui          # 仓库检出目录，换成你自己的

# 1) 后端文件
S=$REPO/src/documents
mkdir -p $CTX/src/documents/management/commands $CTX/src/documents/migrations
cp $S/models.py $S/serialisers.py $S/permissions.py $S/views.py $CTX/src/documents/
cp $S/management/commands/document_exporter.py \
   $S/management/commands/document_importer.py $CTX/src/documents/management/commands/
cp $S/migrations/0031_documentattachment.py $CTX/src/documents/migrations/

# 2) 前端产物（必须先 build，见下）
rm -rf $CTX/frontend && mkdir $CTX/frontend
cp -a $REPO/src/documents/static/frontend/. $CTX/frontend/

# 3) 自检：改动确实在产物里
grep -c preview-loading-overlay $CTX/frontend/zh-CN/main.js   # 必须 ≥1
```

### 前端构建（改动过 src-ui 时才需要）

```bash
export PATH=/opt/pnpm/bin:/home/ubuntu/.hermes/tools/node-26.12.1-linux-x64/bin:$PATH
cd $REPO/src-ui
NODE_OPTIONS=--max-old-space-size=1536 pnpm exec ng build --configuration production
```

2C2G 机器上大约 1-2 分钟，限堆大小是为了避免 OOM。

## 升级到上游新版本

```bash
# 1) 取上游新版本并 rebase（脚本会自动备份分支、检查迁移编号冲突）
cd $REPO
./scripts/fork/rebase-upstream.sh v3.6.0

# 2) 更新 base 镜像 digest（compose override 里的 BASE_IMAGE）
docker pull ghcr.nju.edu.cn/paperless-ngx/paperless-ngx:v3.6.0
docker inspect --format '{{index .RepoDigests 0}}' \
  ghcr.nju.edu.cn/paperless-ngx/paperless-ngx:v3.6.0

# 3) 重新准备上下文 + 构建（见上一节）
cd /opt/paperless
docker compose build webserver

# 4) 切换
docker compose up -d webserver
```

## 回滚

```bash
docker tag paperless-ngx-fork:3.5.1 paperless-ngx-fork:rollback
# 或者直接把 override 里的 image 改回上游镜像，然后：
docker compose up -d webserver
```

数据在 `./data`、`./media`、`./pgdata` 三个 bind mount 里，**换镜像不影响数据**。

## 踩过的坑（都验证过）

| 现象 | 原因 | 处理 |
|---|---|---|
| 健康检查一直 `starting`、端口不通 | `init-tesseract-langs` 在跑 `apt-get update`，网络不可达时永久阻塞 | Dockerfile 里覆盖该脚本（语言包已内置） |
| 启动报 `ocr language chi_sim is not installed` | 镜像里没有中文语言包 | 内置 `chi_sim.traineddata`（注意：该检查看 tessdata 文件，不看 apt 包） |
| 前端改动没生效 | 只覆盖了 `src/documents/static/`，而服务读的是 `STATIC_ROOT` | Dockerfile 里两个路径都 COPY |
| 浏览器仍显示旧界面 | 构建产物文件名不变（`outputHashing: none`） | Ctrl+Shift+R |
| 构建报 `src/documents/migrations/...: not found` | 迁移文件被放到了 `src/documents/` 而不是 `migrations/` 子目录 | 检查上下文目录结构 |
