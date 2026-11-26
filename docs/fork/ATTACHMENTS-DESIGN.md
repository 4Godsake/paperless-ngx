# 多附件功能设计方案

> 状态：设计稿，未实现。基于上游 v3.5.1 的代码结构。
> 目标读者：实现者 + 评审者。

## 1. 目标与非目标

**目标**

- 一个 `Document` 可以挂 N 个附件（图片、PDF），典型场景：说明书 PDF + 产品图 + 订单截图
- 附件可独立上传、查看、下载、删除，**不影响原文档**
- 备份/导出/迁移时附件不丢
- 对上游代码的改动面尽可能小，rebase 冲突可控

**非目标（第一阶段不做）**

- 附件参与全文检索
- 附件 OCR
- 附件版本管理
- 附件在线预览除图片/PDF 之外的格式

## 2. 数据模型

新增到 `src/documents/models.py` **文件末尾**（上游习惯把新模型追加在尾部，这样冲突只在末尾一处）：

```python
def attachment_upload_path(instance: "DocumentAttachment", filename: str) -> str:
    safe = Path(filename).name  # 去掉任何路径成分，防穿越
    return f"attachments/{instance.document_id}/{uuid4().hex[:8]}_{safe}"


class DocumentAttachment(models.Model):
    document = models.ForeignKey(
        Document,
        on_delete=models.CASCADE,
        related_name="attachments",
    )
    file = models.FileField(upload_to=attachment_upload_path, max_length=255)
    original_name = models.CharField(max_length=255)
    mime_type = models.CharField(max_length=127)
    size = models.BigIntegerField()
    checksum = models.CharField(max_length=64, db_index=True)
    created = models.DateTimeField(auto_now_add=True, db_index=True)
    owner = models.ForeignKey(
        User,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="+",
    )

    class Meta:
        ordering = ("created",)
        constraints = [
            models.UniqueConstraint(
                fields=["document", "checksum"],
                name="unique_attachment_per_document",
            ),
        ]
```

设计要点：

- **`checksum` 唯一约束**：同一文档重复拖同一张图不会存两份，直接返回已存在的那条
- **`on_delete=CASCADE`**：删文档时数据库记录自动清；但**文件不会被自动删**，需要 `post_delete` 信号补一刀（见第 4 节）
- **`owner` 用 SET_NULL**：用户被删不该连带删附件

## 3. 存储布局

```
MEDIA_ROOT/
├── documents/          # 上游在用，禁止写入
├── thumbnails/         # 上游在用
└── attachments/        # 新增
    └── <document_id>/
        ├── a1b2c3d4_产品正面.jpg
        └── e5f6a7b8_订单截图.png
```

**为什么不放进 `documents/`**：上游的 `document_renamer`、`sanity_checker`、`document_exporter` 都会扫描 `documents/` 目录，混进去会被当成文档处理，甚至被一致性检查判为"孤儿文件"删掉。独立目录是硬要求。

按 `document_id` 分子目录，删除文档时直接 `rm -rf attachments/<id>` 即可，不用遍历。

## 4. 文件生命周期

| 时机 | 动作 |
|---|---|
| 上传 | 校验通过后写盘，落库 |
| 删除单条附件 | 先删文件，再删记录（反过来会产生孤儿文件） |
| 删除文档 | `post_delete` 信号里清理 `attachments/<doc_id>/` 整个目录 |
| 导出 | 见第 6 节 |
| 一致性检查 | `sanity_checker` 里加一段：DB 有记录但文件不存在 / 目录有文件但没记录，都报 warning |

`post_delete` 建议挂在 `DocumentAttachment` 上而不是 `Document` 上，这样单条删除和级联删除都能覆盖。

## 5. API 设计

**实现方式：`@action` 挂在 `DocumentViewSet` 上**，与上游 notes 完全一致（`src/documents/views.py` 里 `notes` 那个 action），这样**不需要改 `paperless/urls.py`**，减少一个冲突点。

| 方法 | 路径 | 说明 | 需要的文档权限 |
|---|---|---|---|
| GET | `/api/documents/{id}/attachments/` | 列出附件（无分页） | `view_document` |
| POST | `/api/documents/{id}/attachments/` | multipart 上传，字段 `file` | `change_document` |
| GET | `/api/documents/{id}/attachments/{aid}/` | 单条元数据 | `view_document` |
| GET | `/api/documents/{id}/attachments/{aid}/download/` | 下载/内联查看 | `view_document` |
| DELETE | `/api/documents/{id}/attachments/{aid}/` | 删除 | `change_document` |

响应体：

```json
{
  "id": 7,
  "original_name": "产品正面.jpg",
  "mime_type": "image/jpeg",
  "size": 248193,
  "checksum": "9f2c...",
  "created": "2026-11-26T10:30:00+08:00",
  "download_url": "/api/documents/42/attachments/7/download/"
}
```

**限制（走 settings，可配）**

| 项 | 默认值 | 说明 |
|---|---|---|
| 单文件大小 | 25 MB | 超过返回 400，Django 的 `FILE_UPLOAD_MAX_MEMORY_SIZE` 也要同步调 |
| 单文档附件数 | 50 | 超了返回 400 |
| MIME 白名单 | `image/*`、`application/pdf` | 白名单优于黑名单，拒绝一切可执行类型 |

**必须做的安全校验**

- 文件名只取 `Path(name).name`，杜绝 `../../etc/passwd`
- MIME 以**文件头探测**为准（`python-magic` 或 Pillow 验证），不信任客户端传来的 Content-Type
- 图片类用 Pillow 打开一次，验证不是伪装成图片的可执行文件
- 下载响应加 `Content-Disposition: attachment`，避免 SVG 之类的 XSS 风险

**审计**：照上游 notes 的写法

```python
if settings.AUDIT_LOG_ENABLED:
    LogEntry.objects.log_create(
        instance=doc,
        changes={"Attachment Added": ["None", attachment.id]},
        action=LogEntry.Action.UPDATE,
    )
```

**一个刻意的设计判断**：上传/删除附件时**不更新** `doc.modified`、**不触发** `add_or_update` 搜索索引重建。理由是附件不参与检索，若更新 modified 会导致每次加附件都把文档顶到列表最前、还白白重建一次索引，在 2G 内存的机器上代价明显。

## 6. 导出/导入必须同步改

这部分容易漏，漏了就是**备份静默丢附件**。

| 文件 | 要做什么 |
|---|---|
| `src/documents/management/commands/document_exporter.py` | 导出时把 `attachments/` 一起打包，manifest 里记 `document_id → [附件元数据]` |
| `src/documents/management/commands/document_importer.py` | 导入时恢复附件目录与记录，注意 `document_id` 在新库会变，要用 manifest 里的映射重建关联 |

只做 API 不做这两个命令，等于给你的数据埋了个坑：迁移到本地服务器时附件全丢。

## 7. 前端改动

刻意把附件面板做成**独立组件**，父组件只加一行，把冲突面压到最小：

| 文件 | 改动 |
|---|---|
| `src-ui/src/app/components/document-attachments/document-attachments.component.{ts,html,scss}` | **新建**，列表 + 拖拽上传 + 缩略图 + 删除确认 |
| `src-ui/src/app/components/document-detail/document-detail.component.html` | 加一行 `<pngx-document-attachments [document]="document" />` |
| `src-ui/src/app/services/rest/document.service.ts` | 加 `getAttachments` / `uploadAttachment` / `deleteAttachment` |
| `src-ui/src/locale/messages.xlf` | 由 `ng extract-i18n` 生成，**不要手工改** |

交互细节：

- 图片附件显示缩略图（复用上游已有的缩略图管道不现实，直接 `<img>` + 缩略尺寸，必要时后端出缩略图）
- 点击图片走 `download_url` 内联打开，PDF 同理
- 删除要二次确认，文案明确"只删附件，不影响文档本身"

## 8. OCR 与检索取舍

第一阶段：**附件不 OCR、不进索引**。

- 2G 内存的机器上，多附件 OCR 会把内存打爆（现有 OCR 已经在吃 swap）
- 附件多是产品图、订单截图，文字价值低于说明书正文
- 预留开关 `PAPERLESS_ATTACHMENT_OCR`（默认 `false`），将来开启时走异步任务，**不要同步阻塞上传请求**

## 9. 权限

- 新增 `PaperlessAttachmentPermissions`，照抄 `src/documents/permissions.py` 里的 `PaperlessNotePermissions` 结构
- 统一用 `has_perms_owner_aware(user, "...", doc)` 判断，与上游一致
- 越权时返回 **403**（与上游 notes 行为保持一致，虽然 404 更能隐藏资源存在性，但一致性优先）

## 10. 提交切分（决定 rebase 成本）

**每个 commit 单独可编译、可测试**，rebase 时冲突能精确落到某个 commit：

| # | commit message | 涉及文件 |
|---|---|---|
| 1 | `feat(attachments): add DocumentAttachment model and migration` | models.py、migrations/0031、admin.py |
| 2 | `feat(api): attachment upload/list/download/delete endpoints` | serialisers.py、views.py、permissions.py |
| 3 | `feat(export): include attachments in exporter and importer` | 两个 management command |
| 4 | `feat(ui): attachment panel in document detail` | src-ui 三个文件 + 新建组件 |
| 5 | `test(attachments): cover upload, dedupe, permissions, cleanup` | tests/ |

## 11. 工作量评估

| 部分 | 估时 |
|---|---|
| 模型 + 迁移 + admin | 0.5 天 |
| API（含校验、权限、审计） | 1 天 |
| 导出/导入 | 0.5 天 |
| 前端组件 + 联调 | 3～4 天 |
| 测试 | 1 天 |
| **合计** | **约 1 周** |

前端占大头，且必须在本地开发（这台 2G 服务器编不动 Angular）。

## 12. 未决问题（需要拍板）

1. 附件要不要参与全文检索？设计默认**不参与**
2. 单文件上限 25MB 够不够？手机拍的订单截图一般 2～5MB
3. 要不要允许上传 PDF 作为附件？默认允许
4. 删除文档时附件是否直接物理删除，还是先进回收站？设计默认**直接删**

## 13. 一条可以省掉全部维护成本的路

在实现之前，值得花半天向上游提一个 feature request（issue 或 Discussion），说明场景和数据模型。有两种结果：

- **上游接受** → 走上游 PR 流程，合入后你永久免维护，这是最优解
- **上游拒绝**（很可能是"设计如此，建议合并 PDF"）→ 我们再在自己的 fork 里实现，且手里已经有了上游维护者的回复，未来升级时心里有数

建议顺序：**先提 issue 探路（半天）→ 同时按本设计在我们 fork 里做（并行不冲突）**。如果上游一个月内明确接受，就切换成 PR 模式。
