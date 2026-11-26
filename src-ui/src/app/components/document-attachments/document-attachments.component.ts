import { CommonModule } from '@angular/common'
import {
  Component,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core'
import { firstValueFrom } from 'rxjs'
import {
  DocumentAttachment,
  DocumentAttachmentsService,
} from 'src/app/services/rest/document-attachments.service'

const ACCEPT_TYPES =
  '.png,.jpg,.jpeg,.gif,.webp,.tif,.tiff,.bmp,.heic,' +
  '.pdf,.txt,.csv,.zip,.7z,.rar,.gz,' +
  '.doc,.docx,.xls,.xlsx,.ppt,.pptx,.eml'

@Component({
  selector: 'pngx-document-attachments',
  standalone: true,
  imports: [CommonModule],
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
                target="_blank"
                rel="noopener"
                class="text-truncate flex-grow-1"
                [title]="attachment.original_name"
                >{{ attachment.original_name }}</a
              >
              <small class="text-muted text-nowrap">{{
                humanSize(attachment.size)
              }}</small>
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
  `,
})
export class DocumentAttachmentsComponent {
  private attachmentsService = inject(DocumentAttachmentsService)

  readonly documentId = input.required<number>()
  readonly editable = input<boolean>(false)

  readonly maxMb = 25
  readonly acceptTypes = ACCEPT_TYPES
  readonly attachments = signal<DocumentAttachment[]>([])
  readonly loading = signal(false)
  readonly uploading = signal(false)
  readonly error = signal<string | null>(null)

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
