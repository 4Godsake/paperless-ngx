import { HttpClient } from '@angular/common/http'
import { Injectable, inject } from '@angular/core'
import { Observable } from 'rxjs'

export interface DocumentAttachment {
  id: number
  original_name: string
  mime_type: string
  size: number
  checksum: string
  created: string
  download_url: string
}

@Injectable({
  providedIn: 'root',
})
export class DocumentAttachmentsService {
  private http = inject(HttpClient)

  private base(documentId: number): string {
    return `/api/documents/${documentId}/attachments/`
  }

  list(documentId: number): Observable<DocumentAttachment[]> {
    return this.http.get<DocumentAttachment[]>(this.base(documentId))
  }

  upload(documentId: number, file: File): Observable<DocumentAttachment> {
    const formData = new FormData()
    formData.append('file', file, file.name)
    return this.http.post<DocumentAttachment>(this.base(documentId), formData)
  }

  remove(
    documentId: number,
    attachmentId: number
  ): Observable<DocumentAttachment[]> {
    return this.http.delete<DocumentAttachment[]>(
      `${this.base(documentId)}?id=${attachmentId}`
    )
  }

  /** Inline URL, lets the browser render the file instead of downloading it. */
  inlineUrl(attachment: DocumentAttachment): string {
    return `${attachment.download_url}?inline=1`
  }

  /** Fetch a text-ish attachment for preview (disposition is irrelevant here). */
  text(attachment: DocumentAttachment): Observable<string> {
    return this.http.get(attachment.download_url, { responseType: 'text' })
  }
}
