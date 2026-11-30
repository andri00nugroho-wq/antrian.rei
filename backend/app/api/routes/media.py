import os
import re
import tempfile
import uuid
from pathlib import Path

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ...config import get_settings
from ...database import get_db
from ...models import MediaAsset, User, UserRole
from ...schemas import MediaUploadRead
from ...security import BranchScope, get_branch_scope, require_superadmin
from ...services.activity_service import record_activity

router = APIRouter(tags=["Media"])
_FILENAME = re.compile(r"[a-f0-9]{32}\.(?:mp4|webm)")
_CHUNK_SIZE = 64 * 1024
_MEDIA_TYPES = {".mp4": "video/mp4", ".webm": "video/webm"}


def media_directory() -> Path:
    settings = get_settings()
    path = Path(settings.media_dir) if settings.media_dir else Path(__file__).resolve().parents[2] / "var" / "media"
    path.mkdir(parents=True, exist_ok=True)
    return path.resolve()


def valid_media_signature(extension: str, prefix: bytes) -> bool:
    if extension == ".mp4":
        return len(prefix) >= 12 and prefix[4:8] == b"ftyp"
    return prefix.startswith(b"\x1aE\xdf\xa3")


async def _save_uploaded_media(
    file: UploadFile,
    actor: User,
    branch_id: uuid.UUID | None,
    db: AsyncSession,
) -> MediaUploadRead:
    extension = Path(file.filename or "").suffix.lower()
    if extension not in _MEDIA_TYPES:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Hanya file MP4 atau WebM yang diizinkan")
    if file.content_type not in set(_MEDIA_TYPES.values()):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Tipe file harus video MP4 atau WebM")
    max_bytes = get_settings().media_max_bytes
    if file.size is not None and file.size > max_bytes:
        raise HTTPException(status_code=status.HTTP_413_CONTENT_TOO_LARGE, detail="Ukuran video melebihi batas")
    directory = media_directory()
    filename = f"{uuid.uuid4().hex}{extension}"
    destination = directory / filename
    temporary_path: Path | None = None
    size = 0
    prefix = b""
    try:
        with tempfile.NamedTemporaryFile(dir=directory, prefix="upload-", suffix=".part", delete=False) as temporary:
            temporary_path = Path(temporary.name)
            while chunk := await file.read(_CHUNK_SIZE):
                size += len(chunk)
                if size > max_bytes:
                    raise HTTPException(status_code=status.HTTP_413_CONTENT_TOO_LARGE, detail="Ukuran video melebihi batas")
                if len(prefix) < 16:
                    prefix += chunk[: 16 - len(prefix)]
                temporary.write(chunk)
            temporary.flush()
            os.fsync(temporary.fileno())
        if not valid_media_signature(extension, prefix):
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Isi file bukan video MP4 atau WebM yang valid")
        os.replace(temporary_path, destination)
        temporary_path = None
        asset = MediaAsset(
            filename=filename,
            branch_id=branch_id,
            uploaded_by=actor.id,
            content_type=_MEDIA_TYPES[extension],
            size_bytes=size,
        )
        db.add(asset)
        await db.flush()
        await record_activity(
            db,
            actor=actor,
            branch_id=asset.branch_id,
            action="media.uploaded",
            entity_type="media",
            entity_id=asset.filename,
            summary=f"Video {_MEDIA_TYPES[extension]} diunggah",
            metadata={"content_type": asset.content_type, "size_bytes": asset.size_bytes},
        )
        await db.commit()
    except Exception:
        destination.unlink(missing_ok=True)
        raise
    finally:
        await file.close()
        if temporary_path is not None:
            temporary_path.unlink(missing_ok=True)
    return MediaUploadRead(
        url=f"/api/media/{filename}",
        filename=filename,
        content_type=_MEDIA_TYPES[extension],
        size_bytes=size,
    )


@router.post("/admin/media", response_model=MediaUploadRead, status_code=status.HTTP_201_CREATED)
async def upload_media(
    file: UploadFile = File(...),
    scope: BranchScope = Depends(get_branch_scope),
    db: AsyncSession = Depends(get_db),
):
    branch_id = None if scope.user.role == UserRole.SUPERADMIN else scope.branch.id
    return await _save_uploaded_media(file, scope.user, branch_id, db)


@router.post("/superadmin/media", response_model=MediaUploadRead, status_code=status.HTTP_201_CREATED)
async def upload_superadmin_media(
    file: UploadFile = File(...),
    actor: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    return await _save_uploaded_media(file, actor, None, db)


@router.get("/media/{filename}")
async def serve_media(filename: str, db: AsyncSession = Depends(get_db)):
    if not _FILENAME.fullmatch(filename):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Media tidak ditemukan")
    asset = await db.scalar(select(MediaAsset.filename).where(MediaAsset.filename == filename))
    if not asset:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Media tidak ditemukan")
    path = media_directory() / filename
    if not path.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Media tidak ditemukan")
    return FileResponse(
        path,
        media_type=_MEDIA_TYPES[path.suffix],
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )
