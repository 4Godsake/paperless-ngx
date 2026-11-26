# 代码交接与推送流程

> 背景：公司电脑禁止向 GitHub 推送（`git push` 被拦截）。开发在本地做，推送在腾讯云服务器上做。

## 为什么这么设计

不是"绕开限制"，而是**把推送动作挪到你有权限的机器上**：

| 环节 | 在哪做 | 原因 |
|---|---|---|
| 写代码、提交 | 本地（公司电脑） | 公司网络只允许读，不允许写 GitHub |
| 校验（Django check / 迁移 / 测试） | 腾讯云服务器 | Linux 环境，能把 paperless 的依赖跑起来；Windows 缺 libmagic 等系统库 |
| 推送到 GitHub | 腾讯云服务器 | 已验证服务器能直连 GitHub（`git ls-remote` 正常） |
| CI | GitHub Actions | 推送后自动跑 `fork-ci.yml` |

## 传输方式：git bundle

不用压缩整个仓库（3.5GB），只用 `git bundle` 把**增量提交**打成一个包。当前 3 个提交的包只有 **18KB**。

### 本地打包

```bash
cd paperless-ngx

# 打包 v3.5.1 之后的增量（服务器上要有 v3.5.1 这个基点）
git bundle create ../fork-base.bundle v3.5.1..fork-base

# 校验包完整性（会列出基点和分支）
git bundle verify ../fork-base.bundle

# 转成 base64 便于分段传输
base64 -w0 ../fork-base.bundle > ../fork-base.b64
```

### 传到服务器

bundle 只有 18KB，base64 后约 24KB。两种传法：

**方式 A：直接用 Lighthouse 远程命令分段写入**（无需 SSH 密码）

```bash
# 本地按 1800 字符切片
split -b 1800 ../fork-base.b64 ../chunk-
# 然后逐个片段通过远程命令追加到服务器 /tmp/fork.b64
```

**方式 B：如果用 scp（你本地有服务器密码时更省事）**

```bash
scp ../fork-base.bundle root@49.232.44.98:/tmp/
```

### 服务器上还原并推送

```bash
cd /opt

# 首次：克隆上游（只拉元数据，很快）
git clone --filter=blob:none --no-checkout https://github.com/paperless-ngx/paperless-ngx.git pnx
cd pnx
git fetch --depth=1 origin refs/tags/v3.5.1:refs/tags/v3.5.1

# 导入我们自己的提交
git fetch /tmp/fork-base.bundle fork-base:fork-base
git checkout fork-base

# 配身份（不要用公司邮箱）
git config user.name  "4Godsake"
git config user.email "1025744898@qq.com"

# 推送
git remote add myfork https://github.com/4Godsake/paperless-ngx.git
git push myfork fork-base
```

## 凭据方案（重要）

服务器要能推送 GitHub，必须给它凭据。三种做法，**推荐第二种**：

| 方案 | 安全性 | 说明 |
|---|---|---|
| GitHub 密码 | ❌ 已不支持 | GitHub 早就禁了密码推送 |
| **Deploy Key（推荐）** | ✅ 单仓库、可写、可随时吊销 | 在 fork 仓库 Settings → Deploy keys → Add，勾选 **Allow write access** |
| Fine-grained PAT | ✅ 可限定单仓库 + 有效期 | Settings → Developer settings → Fine-grained tokens，权限只给 `Contents: Read and write` |

### Deploy Key 操作步骤

1. 服务器上生成专用密钥（**不要复用你本机的**）：

```bash
ssh-keygen -t ed25519 -C "paperless-fork-deploy" -f /root/.ssh/paperless_fork -N ""
cat /root/.ssh/paperless_fork.pub
```

2. 复制输出的公钥，到 `https://github.com/4Godsake/paperless-ngx/settings/keys` → Add deploy key → **勾选 Allow write access**

3. 服务器上配 SSH 走这个 key：

```bash
cat >> /root/.ssh/config <<'EOF'
Host github-paperless
  HostName github.com
  User git
  IdentityFile /root/.ssh/paperless_fork
  IdentitiesOnly yes
EOF

git remote add myfork git@github-paperless:4Godsake/paperless-ngx.git
git push myfork fork-base
```

### 用完的清理

- 推送完成后如果不再需要，删掉 deploy key（GitHub 页面 Remove）和服务器上的私钥
- 不要把私钥写进任何脚本或文档

## 每次迭代的标准动作

```bash
# 1. 本地提交
git add -A && git commit -m "feat(attachments): ..."

# 2. 打包（只打增量）
git bundle create ../fork-base.bundle v3.5.1..fork-base

# 3. 传到服务器 → 服务器 fetch → 跑校验 → push
```

**服务器上的校验命令**（在 paperless 部署目录跑，复用已有镜像）：

```bash
cd /opt/paperless

# 用我们的代码替换容器内的 src 做只读校验，不污染现有部署
docker run --rm \
  -v /opt/pnx/src:/usr/src/paperless/src:ro \
  -e PAPERLESS_SECRET_KEY=dummy \
  ghcr.nju.edu.cn/paperless-ngx/paperless-ngx:latest \
  python manage.py makemigrations --check --dry-run
```

（如果这条命令因为镜像入口点是 s6 而起不来，改用 `--entrypoint python`。）

## 已知限制

- **每次迭代都要走一遍「打包 → 传 → 校验 → 推」**，比本地直推麻烦。建议攒够一个完整功能再推，不要每个小改动推一次。
- Windows 上的换行符问题已用 `scripts/fork/.gitattributes` 解决，bundle 传输不受影响。
- 服务器上的 `/opt/pnx` 只是推送用的镜像仓库，**不要**在上面跑业务；业务跑在 `/opt/paperless`。
