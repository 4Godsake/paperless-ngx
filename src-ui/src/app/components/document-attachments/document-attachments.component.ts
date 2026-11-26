import { CommonModule } from '@angular/common'
import {
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core'
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser'
import { firstValueFrom } from 'rxjs'
import {
  DocumentAttachment,
  DocumentAttachmentsService,
} from 'src/app/services/rest/document-attachments.service'

type PreviewKind = 'image' | 'pdf' | 'text'

const ACCEPT_TYPES =
  '.png,.jpg,.jpeg,.gif,.webp,.tif,.tiff,.bmp,.heic,' +
  '.pdf,.txt,.csv,.zip,.7z,.rar,.gz,' +
  '.doc,.docx,.xls,.xlsx,.ppt,.pptx,.eml'

@Component({
  selector: 'pngx-document-attachments',
  standalone: true,
  imports: [CommonModule],
  styles: [
    `
      .att-backdrop {
        position: fixed;
        inset: 0;
        z-index: 1080;
        background: rgba(0, 0, 0, 0.65);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 1rem;
      }
      .att-dialog {
        background: var(--bs-body-bg, #fff);
        color: var(--bs-body-color, #212529);
        border-radius: 0.5rem;
        width: min(1100px, 100%);
        height: min(86vh, 900px);
        display: flex;
        flex-direction: column;
        overflow: hidden;
        box-shadow: 0 10px 40px rgba(0, 0, 0, 0.4);
      }
      .att-body {
        flex: 1 1 auto;
        overflow: auto;
        background: #f1f3f5;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .att-body img {
        max-width: 100%;
        max-height: 100%;
        object-fit: contain;
        display: block;
      }
      .att-body iframe {
        width: 100%;
        height: 100%;
        border: 0;
        background: #fff;
      }
      .att-body pre {
        margin: 0;
        padding: 0.75rem;
        width: 100%;
        height: 100%;
        overflow: auto;
        white-space: pre-wrap;
        word-break: break-word;
        background: #fff;
        text-align: left;
      }
    `,
  ],
  template: `
    <div class="mb-3">
      @if (editable()) {
        <div class="mb-2">
          <input
            id="attachment-upload"
            type="file"
            class="form-control form-control-sm"
            [attr.accept]="acceptTypes"
            [disabled]="uploading()"
            (change)="onFileSelected($event)"
          />
          <small class="text-muted">
            Images, PDF, Office, text and archives (ZIP/7z/RAR), up to
            {{ maxMb }} MB each.
          </small>
        </div>
      }

      @if (error()) {
        <div class="alert alert-warning py-1 px-2 small mb-2">{{ error() }}</div>
      }

      @if (loading() || uploading()) {
        <div class="spinner-border spinner-border-sm" role="status"></div>
      } @else if (attachments().length === 0) {
        <p class="text-muted mb-0">No attachments yet.</p>
      } @else {
        <ul class="list-unstyled mb-0">
          @for (attachment of attachments(); track attachment.id) {
            <li class="d-flex align-items-center gap-2 py-1 border-bottom">
              <a
                [href]="attachment.download_url"
                class="text-truncate flex-grow-1"
                [title]="attachment.original_name"
                >{{ attachment.original_name }}</a
              >
              <small class="text-muted text-nowrap">{{
                humanSize(attachment.size)
              }}</small>
              @if (previewKindOf(attachment); as kind) {
                <button
                  type="button"
                  class="btn btn-sm btn-outline-secondary"
                  (click)="openPreview(attachment)"
                >
                  Preview
                </button>
              }
              @if (editable()) {
                <button
                  type="button"
                  class="btn btn-sm btn-outline-danger"
                  (click)="remove(attachment)"
                >
                  Delete
                </button>
              }
            </li>
          }
        </ul>
      }
    </div>

    @if (previewAttachment(); as preview) {
      <div class="att-backdrop" (click)="closePreview()">
        <div class="att-dialog" (click)="$event.stopPropagation()">
          <div
            class="d-flex align-items-center gap-2 px-3 py-2 border-bottom"
          >
            <strong class="text-truncate flex-grow-1">{{
              preview.original_name
            }}</strong>
            <a
              class="btn btn-sm btn-outline-secondary"
              [href]="preview.download_url"
              >Download</a
            >
            <button
              type="button"
              class="btn btn-sm btn-outline-secondary"
              (click)="closePreview()"
            >
              Close
            </button>
          </div>

          <div class="att-body">
            @switch (previewKind()) {
              @case ('image') {
                <img [src]="inlineUrl(preview)" [alt]="preview.original_name" />
              }
              @case ('pdf') {
                <iframe [src]="pdfUrl()" [title]="preview.original_name"></iframe>
              }
              @default {
                @if (previewLoading()) {
                  <div class="spinner-border" role="status"></div>
                } @else {
                  <pre>{{ previewText() }}</pre>
                }
              }
            }
          </div>
        </div>
      </div>
    }
  `,
})
export class DocumentAttachmentsComponent {
  private attachmentsService = inject(DocumentAttachmentsService)
  private sanitizer = inject(DomSanitizer)

  readonly documentId = input.required<number>()
  readonly editable = input<boolean>(false)

  readonly maxMb = 25
  readonly acceptTypes = ACCEPT_TYPES
  readonly attachments = signal<DocumentAttachment[]>([])
  readonly loading = signal(false)
  readonly uploading = signal(false)
  readonly error = signal<string | null>(null)

  readonly previewAttachment = signal<DocumentAttachment | null>(null)
  readonly previewText = signal<string>('')
  readonly previewLoading = signal(false)

  readonly previewKind = computed<PreviewKind | null>(() => {
    const attachment = this.previewAttachment()
    return attachment ? this.previewKindOf(attachment) : null
  })

  readonly pdfUrl = computed<SafeResourceUrl | null>(() => {
    const attachment = this.previewAttachment()
    if (!attachment || this.previewKind() !== 'pdf') {
      return null
    }
    return this.sanitizer.bypassSecurityTrustResourceUrl(
      this.attachmentsService.inlineUrl(attachment)
    )
  })

  constructor() {
    // React to the input instead of reading it once in ngOnInit: the tab
    // content can be instantiated before the document id is bound, which
    // previously produced GET /api/documents/undefined/attachments/.
    effect(() => {
      const id = this.documentId()
      if (!id) {
        return
      }
      untracked(() => this.reload())
    })
  }

  reload(): void {
    this.loading.set(true)
    this.error.set(null)
    this.attachmentsService.list(this.documentId()).subscribe({
      next: (attachments) => {
        this.attachments.set(attachments)
        this.loading.set(false)
      },
      error: () => {
        this.attachments.set([])
        this.loading.set(false)
        this.error.set('Could not load attachments.')
      },
    })
  }

  /** Which previewer applies, or null when the format cannot be rendered. */
  previewKindOf(attachment: DocumentAttachment): PreviewKind | null {
    const mime = (attachment.mime_type || '').toLowerCase()
    if (mime.startsWith('image/') && mime !== 'image/svg+xml') {
      return 'image'
    }
    if (mime === 'application/pdf') {
      return 'pdf'
    }
    if (['text/plain', 'text/csv', 'message/rfc822'].includes(mime)) {
      return 'text'
    }
    return null
  }

  inlineUrl(attachment: DocumentAttachment): string {
    return this.attachmentsService.inlineUrl(attachment)
  }

  openPreview(attachment: DocumentAttachment): void {
    this.previewAttachment.set(attachment)
    this.previewText.set('')
    if (this.previewKindOf(attachment) !== 'text') {
      return
    }
    this.previewLoading.set(true)
    this.attachmentsService.text(attachment).subscribe({
      next: (text) => {
        this.previewText.set(text)
        this.previewLoading.set(false)
      },
      error: () => {
        this.previewText.set('Could not load the file content.')
        this.previewLoading.set(false)
      },
    })
  }

  closePreview(): void {
    this.previewAttachment.set(null)
    this.previewText.set('')
  }

  onFileSelected(event: Event): void {
    const element = event.target as HTMLInputElement
    const file = element.files && element.files[0]
    element.value = ''
    if (!file) {
      return
    }
    this.upload(file)
  }

  private upload(file: File): void {
    this.uploading.set(true)
    this.error.set(null)
    this.attachmentsService.upload(this.documentId(), file).subscribe({
      next: () => {
        this.uploading.set(false)
        this.reload()
      },
      error: (err) => {
        this.uploading.set(false)
        const detail =
          err && err.error && err.error.file
            ? err.error.file
            : 'Upload failed (check the file type and size).'
        this.error.set(String(detail))
      },
    })
  }

  async remove(attachment: DocumentAttachment): Promise<void> {
    const confirmed = window.confirm(
      `Delete "${attachment.original_name}"? The file is removed for good.`
    )
    if (!confirmed) {
      return
    }
    try {
      await firstValueFrom(
        this.attachmentsService.remove(this.documentId(), attachment.id)
      )
      this.reload()
    } catch {
      this.error.set('Could not delete the attachment.')
    }
  }

  humanSize(bytes: number): string {
    if (!bytes) {
      return '0 B'
    }
    const units = ['B', 'KB', 'MB', 'GB']
    let value = bytes
    let unit = 0
    while (value >= 1024 && unit < units.length - 1) {
      value = value / 1024
      unit++
    }
    return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`
  }
}
