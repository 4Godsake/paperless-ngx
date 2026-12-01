# fork 镜像：在上游镜像上加一层，只覆盖附件功能相关文件
#
# 构建上下文由 scripts 或手工准备，结构：
#   Dockerfile
#   chi_sim.traineddata
#   src/documents/*.py + migrations/ + management/commands/
#   frontend/            # 前端构建产物（src/documents/static/frontend 的内容）
#
# 用法：
#   docker build -t paperless-ngx-fork:<版本> \
#     --build-arg BASE_IMAGE=<上游镜像@digest> .

ARG BASE_IMAGE=ghcr.io/paperless-ngx/paperless-ngx:latest
FROM ${BASE_IMAGE}

# 中文 OCR 语言包直接内置，避免启动时联网下载
COPY --chown=paperless:paperless chi_sim.traineddata /usr/share/tesseract-ocr/5/tessdata/chi_sim.traineddata

# 上游的 init 脚本只认 apt 包（dpkg --status tesseract-ocr-<lang>），会在启动时
# 执行 apt-get update。容器无法稳定访问 Debian 镜像时该步骤会永久阻塞，
# 导致 svc-webserver 永远不启动（表现为健康检查一直 starting、端口不通）。
# 语言包已内置，这里直接跳过。
RUN printf "%s\n" \
  "#!/command/with-contenv /usr/bin/bash" \
  "# Language packs are baked into this image (chi_sim.traineddata)." \
  "# Upstream installs them via apt at startup, which blocks when the container" \
  "# cannot reach the Debian mirrors." \
  "echo \"[init-tesseract-langs] using baked language packs, skipping apt\"" \
  "exit 0" \
  > /etc/s6-overlay/s6-rc.d/init-tesseract-langs/run \
  && chmod +x /etc/s6-overlay/s6-rc.d/init-tesseract-langs/run

# 后端：附件模型 / 序列化器 / 权限 / 视图 / 导出导入 / 迁移
COPY --chown=paperless:paperless src/documents/models.py        /usr/src/paperless/src/documents/models.py
COPY --chown=paperless:paperless src/documents/serialisers.py   /usr/src/paperless/src/documents/serialisers.py
COPY --chown=paperless:paperless src/documents/permissions.py   /usr/src/paperless/src/documents/permissions.py
COPY --chown=paperless:paperless src/documents/views.py         /usr/src/paperless/src/documents/views.py
COPY --chown=paperless:paperless src/documents/management/commands/document_exporter.py /usr/src/paperless/src/documents/management/commands/document_exporter.py
COPY --chown=paperless:paperless src/documents/management/commands/document_importer.py /usr/src/paperless/src/documents/management/commands/document_importer.py
COPY --chown=paperless:paperless src/documents/migrations/0031_documentattachment.py /usr/src/paperless/src/documents/migrations/0031_documentattachment.py

# 前端产物同时放进源目录与 STATIC_ROOT（服务实际读取的是后者）
COPY --chown=paperless:paperless frontend/ /usr/src/paperless/src/documents/static/frontend/
COPY --chown=paperless:paperless frontend/ /usr/src/paperless/static/frontend/
