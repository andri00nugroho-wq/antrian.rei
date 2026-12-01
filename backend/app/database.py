import asyncio
from collections.abc import AsyncGenerator

from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Session

from .config import get_settings

settings = get_settings()
engine_kwargs: dict = {"pool_pre_ping": True}
if settings.database_url.startswith("sqlite"):
    engine_kwargs["connect_args"] = {"check_same_thread": False}
else:
    engine_kwargs.update(pool_size=20, max_overflow=30, pool_recycle=1800)

engine = create_async_engine(settings.database_url, **engine_kwargs)
SessionLocal = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


async def _publish_realtime_events(events: list[tuple[str, str, dict]]) -> None:
    from .services.realtime import hub

    for channel, event_name, data in events:
        try:
            await hub.publish(channel, event_name, data)
        except Exception:
            pass


@event.listens_for(Session, "after_commit")
def _after_commit_publish_realtime(session: Session) -> None:
    events = session.info.pop("_realtime_events", None)
    if not events:
        return
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    loop.create_task(_publish_realtime_events(events))


@event.listens_for(Session, "after_rollback")
def _after_rollback_clear_realtime(session: Session) -> None:
    session.info.pop("_realtime_events", None)


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    async with SessionLocal() as session:
        try:
            yield session
        except Exception:
            await session.rollback()
            raise
