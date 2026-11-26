import json
from pathlib import Path

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command

from documents.models import DocumentAttachment
from paperless_testing.factories import DocumentFactory


@pytest.mark.django_db
def test_attachment_roundtrip(tmp_path, paperless_dirs):
    """Attachments must survive an export -> import round trip."""
    doc = DocumentFactory(title="manual-under-test")

    # DocumentFactory creates the row but does not write the original file into
    # the temporary MEDIA_ROOT; the exporter needs it, so write a stub.
    doc_path = Path(doc.source_path)
    doc_path.parent.mkdir(parents=True, exist_ok=True)
    doc_path.write_bytes(b"%PDF-1.4 stub")

    thumb_path = Path(doc.thumbnail_path)
    thumb_path.parent.mkdir(parents=True, exist_ok=True)
    thumb_path.write_bytes(b"RIFFstub")

    payload_bytes = b"PNG-fake-image-body"
    att = DocumentAttachment.objects.create(
        document=doc,
        original_name="product.png",
        mime_type="image/png",
        size=len(payload_bytes),
        checksum="deadbeefcafe",
        file=SimpleUploadedFile("product.png", payload_bytes),
    )
    att_path = Path(att.file.path)
    assert att_path.is_file()

    export_dir = tmp_path / "export"
    export_dir.mkdir()
    call_command("document_exporter", str(export_dir))

    sidecar = export_dir / "attachments.json"
    assert sidecar.is_file(), "attachments.json missing from export"
    payload = json.loads(sidecar.read_text(encoding="utf-8"))
    assert len(payload["attachments"]) == 1
    rec = payload["attachments"][0]
    assert rec["document_id"] == doc.pk
    assert rec["original_name"] == "product.png"
    assert (export_dir / rec["archive_name"]).is_file()

    # Simulate a fresh restore target: attachment row and both files gone.
    att.hard_delete()
    att_path.unlink(missing_ok=True)
    doc_path.unlink()
    assert DocumentAttachment.objects.count() == 0

    call_command("document_importer", str(export_dir))

    assert doc_path.is_file(), "document file not restored"
    assert DocumentAttachment.objects.count() == 1
    restored = DocumentAttachment.objects.get()
    assert restored.pk == rec["pk"]
    assert restored.document_id == doc.pk
    assert restored.original_name == "product.png"
    rp = Path(restored.file.path)
    assert rp.is_file(), "attachment file not restored"
    assert rp.read_bytes() == payload_bytes, "attachment content differs"
