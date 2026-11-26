import base64
from pathlib import Path

import pytest
from django.contrib.auth.models import User
from django.core.files.uploadedfile import SimpleUploadedFile
from rest_framework.test import APIClient

from documents.models import DocumentAttachment
from paperless_testing.factories import DocumentFactory

PNG_1PX = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQ"
    "DwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
)


def _client(user):
    client = APIClient()
    client.force_authenticate(user=user)
    return client


def _stub_document_files(doc):
    path = Path(doc.source_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"%PDF-1.4 stub")
    thumb = Path(doc.thumbnail_path)
    thumb.parent.mkdir(parents=True, exist_ok=True)
    thumb.write_bytes(b"RIFFstub")


@pytest.mark.django_db
def test_attachment_api_lifecycle(paperless_dirs):
    user = User.objects.create_superuser("tester", "t@example.com", "x")
    doc = DocumentFactory(owner=user)
    _stub_document_files(doc)
    client = _client(user)
    url = f"/api/documents/{doc.pk}/attachments/"

    upload = SimpleUploadedFile("product.png", PNG_1PX, content_type="image/png")
    resp = client.post(url, {"file": upload}, format="multipart")
    assert resp.status_code == 201, resp.content
    body = resp.json()
    assert body["mime_type"] == "image/png"
    assert body["original_name"] == "product.png"
    assert body["size"] == len(PNG_1PX)
    attachment_id = body["id"]
    stored = DocumentAttachment.objects.get(pk=attachment_id)
    stored_path = Path(stored.file.path)
    assert stored_path.is_file()

    # Same bytes again: no duplicate, returns the existing record.
    dup = SimpleUploadedFile("copy.png", PNG_1PX, content_type="image/png")
    resp = client.post(url, {"file": dup}, format="multipart")
    assert resp.status_code == 200, resp.content
    assert resp.json()["id"] == attachment_id
    assert DocumentAttachment.objects.count() == 1

    # List, download, then delete.
    resp = client.get(url)
    assert resp.status_code == 200
    assert len(resp.json()) == 1

    dl = f"{url}{attachment_id}/download/"
    resp = client.get(dl)
    assert resp.status_code == 200
    assert b"".join(resp.streaming_content) == PNG_1PX

    resp = client.delete(f"{url}?id={attachment_id}")
    assert resp.status_code == 200, resp.content
    assert DocumentAttachment.objects.count() == 0
    assert not stored_path.exists(), "file left on disk after delete"


@pytest.mark.django_db
def test_attachment_api_requires_permission(paperless_dirs):
    owner = User.objects.create_superuser("owner", "o@example.com", "x")
    other = User.objects.create_user("other", "n@example.com", "x")
    doc = DocumentFactory(owner=owner)
    _stub_document_files(doc)

    client = _client(other)
    url = f"/api/documents/{doc.pk}/attachments/"
    assert client.get(url).status_code == 403
    upload = SimpleUploadedFile("product.png", PNG_1PX, content_type="image/png")
    resp = client.post(url, {"file": upload}, format="multipart")
    assert resp.status_code == 403
    assert DocumentAttachment.objects.count() == 0
