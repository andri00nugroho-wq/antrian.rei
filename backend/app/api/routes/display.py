import asyncio
from functools import lru_cache
from io import BytesIO

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from ...database import get_db
from ...schemas import DisplayRead
from ...services.branch_service import get_branch
from ...services.queue_service import get_display_payload

router = APIRouter(prefix="/display", tags=["Display"])


@lru_cache(maxsize=256)
def _synthesize_tts_mp3(text: str) -> bytes:
    from gtts import gTTS

    buf = BytesIO()
    tts = gTTS(text=text, lang="id", slow=False)
    tts.write_to_fp(buf)
    return buf.getvalue()


@router.get("", response_model=DisplayRead)
async def display(branch: str | None = Query(default=None, min_length=2, max_length=24), db: AsyncSession = Depends(get_db)):
    branch_data = await get_branch(db, branch, active_only=True)
    return DisplayRead.model_validate(await get_display_payload(db, branch_data))


@router.get("/tts")
async def display_tts(text: str = Query(min_length=2, max_length=280)):
    clean = " ".join(text.split())
    if not clean:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Teks pengumuman kosong")
    try:
        audio = await asyncio.to_thread(_synthesize_tts_mp3, clean)
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Layanan suara sementara tidak tersedia") from exc
    return Response(content=audio, media_type="audio/mpeg", headers={"Cache-Control": "public, max-age=86400"})
