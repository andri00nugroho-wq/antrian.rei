from datetime import timedelta

import pytest

from app.database import SessionLocal
from app.models import DeliveryStatus, Job, JobStatus, MessageDirection, WaMessage
from app.services.apico_id import ApiCoIdError
from app.services.jobs import (
    acknowledge_stream_messages,
    claim_stream_job,
    dispatch_pending_jobs,
    enqueue_job,
)
from app.state_machine import utcnow
from app.worker import process_claimed_job, recover_stuck_jobs


class FakeRedis:
    def __init__(self) -> None:
        self.entries: list[dict[str, str]] = []
        self.acked: list[str] = []
        self.deleted: list[str] = []

    async def xadd(self, stream: str, fields: dict[str, str]) -> str:
        self.entries.append({"stream": stream, **fields})
        return f"{len(self.entries)}-0"

    async def xack(self, stream: str, group: str, *stream_ids: str) -> int:
        self.acked.extend(stream_ids)
        return len(stream_ids)

    async def xdel(self, stream: str, *stream_ids: str) -> int:
        self.deleted.extend(stream_ids)
        return len(stream_ids)


@pytest.mark.asyncio
async def test_dispatch_and_claim_stream_job_once(clean_db) -> None:
    async with SessionLocal() as db:
        job = await enqueue_job(db, "test.job", {"value": 1}, branch_id=clean_db.branch.id)
        await db.commit()
        job_id = str(job.id)

    client = FakeRedis()
    async with SessionLocal() as db:
        assert await dispatch_pending_jobs(db, client) == 1
        assert client.entries == [{"stream": "antrian:jobs", "job_id": job_id}]
        queued = await db.get(Job, job.id)
        assert queued.status == JobStatus.QUEUED

    async with SessionLocal() as db:
        claimed = await claim_stream_job(db, job_id)
        assert claimed is not None
        assert claimed.status == JobStatus.PROCESSING
        assert claimed.attempts == 1
        assert await claim_stream_job(db, job_id) is None


@pytest.mark.asyncio
async def test_dispatch_skips_delayed_job(clean_db) -> None:
    async with SessionLocal() as db:
        job = await enqueue_job(db, "test.delayed", {}, branch_id=clean_db.branch.id, delay_seconds=60)
        await db.commit()
        job_id = job.id

    async with SessionLocal() as db:
        assert await dispatch_pending_jobs(db, FakeRedis()) == 0
        assert (await db.get(Job, job_id)).status == JobStatus.PENDING


@pytest.mark.asyncio
async def test_recover_stale_queued_and_processing_jobs(clean_db) -> None:
    async with SessionLocal() as db:
        queued = Job(
            branch_id=clean_db.branch.id,
            job_type="test.queued",
            payload={},
            status=JobStatus.QUEUED,
            started_at=utcnow() - timedelta(minutes=3),
        )
        processing = Job(
            branch_id=clean_db.branch.id,
            job_type="test.processing",
            payload={},
            status=JobStatus.PROCESSING,
            started_at=utcnow() - timedelta(minutes=11),
        )
        recent = Job(
            branch_id=clean_db.branch.id,
            job_type="test.recent",
            payload={},
            status=JobStatus.QUEUED,
            started_at=utcnow(),
        )
        db.add_all([queued, processing, recent])
        await db.commit()
        ids = (queued.id, processing.id, recent.id)

    await recover_stuck_jobs()

    async with SessionLocal() as db:
        assert (await db.get(Job, ids[0])).status == JobStatus.PENDING
        assert (await db.get(Job, ids[1])).status == JobStatus.PENDING
        assert (await db.get(Job, ids[2])).status == JobStatus.QUEUED


@pytest.mark.asyncio
async def test_acknowledged_stream_entries_are_deleted() -> None:
    client = FakeRedis()
    await acknowledge_stream_messages(client, ["1-0", "2-0"])
    assert client.acked == ["1-0", "2-0"]
    assert client.deleted == ["1-0", "2-0"]


@pytest.mark.asyncio
async def test_worker_marks_ambiguous_apico_id_failure_as_final(clean_db, monkeypatch) -> None:
    async def fail_send(_db, _job) -> None:
        raise ApiCoIdError("status pengiriman belum diketahui", retryable=False)

    monkeypatch.setattr("app.worker.process_job", fail_send)
    async with SessionLocal() as db:
        message = WaMessage(
            branch_id=clean_db.branch.id,
            direction=MessageDirection.OUTBOUND,
            kind="test",
            delivery_status=DeliveryStatus.PENDING,
            payload={},
        )
        db.add(message)
        await db.flush()
        job = Job(
            branch_id=clean_db.branch.id,
            job_type="wa.send",
            payload={"message_id": str(message.id)},
            status=JobStatus.PROCESSING,
            attempts=1,
            max_attempts=5,
        )
        db.add(job)
        await db.commit()
        message_id = message.id
        job_id = job.id

        await process_claimed_job(db, job)

    async with SessionLocal() as db:
        failed_job = await db.get(Job, job_id)
        failed_message = await db.get(WaMessage, message_id)
        assert failed_job.status == JobStatus.FAILED
        assert failed_message.delivery_status == DeliveryStatus.FAILED


@pytest.mark.asyncio
async def test_worker_failure_after_rollback_remains_retryable(clean_db) -> None:
    async with SessionLocal() as db:
        job = Job(
            branch_id=clean_db.branch.id,
            job_type="test.unknown",
            payload={},
            status=JobStatus.PROCESSING,
            attempts=1,
            max_attempts=1,
        )
        db.add(job)
        await db.commit()
        job_id = job.id

        await process_claimed_job(db, job)

    async with SessionLocal() as db:
        failed = await db.get(Job, job_id)
        assert failed.status == JobStatus.FAILED
        assert failed.attempts == 1
        assert failed.last_error.startswith("ValueError:")
