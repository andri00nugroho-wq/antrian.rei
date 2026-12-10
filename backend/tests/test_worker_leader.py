from types import SimpleNamespace

import pytest

from app.worker import WorkerLeaderLock, process_stream_messages


class _ScalarResult:
    def __init__(self, value):
        self._value = value

    def scalar(self):
        return self._value


class _FakeConn:
    def __init__(self, *, lock_result: bool = True, fail_keepalive: bool = False) -> None:
        self.lock_result = lock_result
        self.fail_keepalive = fail_keepalive
        self.closed = False
        self.isolated_autocommit = False
        self.queries: list[str] = []

    async def execution_options(self, **kwargs):
        if kwargs.get("isolation_level") == "AUTOCOMMIT":
            self.isolated_autocommit = True
        return self

    async def execute(self, stmt, _params=None):
        sql = str(stmt)
        self.queries.append(sql)
        if "SELECT 1" in sql:
            if self.fail_keepalive:
                raise RuntimeError("connection lost")
            return _ScalarResult(1)
        if "pg_try_advisory_lock" in sql:
            return _ScalarResult(self.lock_result)
        if "pg_advisory_unlock" in sql:
            return _ScalarResult(True)
        return _ScalarResult(None)

    async def close(self):
        self.closed = True


class _FakeEngine:
    def __init__(self, dialect_name: str, conns: list[_FakeConn]) -> None:
        self.dialect = SimpleNamespace(name=dialect_name)
        self._conns = list(conns)
        self.connect_calls = 0

    async def connect(self):
        self.connect_calls += 1
        return self._conns.pop(0)


@pytest.mark.asyncio
async def test_worker_leader_lock_sqlite_always_leader() -> None:
    engine = _FakeEngine("sqlite", [])
    leader = WorkerLeaderLock(engine)  # type: ignore[arg-type]
    assert await leader.ensure(0.0) is True
    assert leader.is_leader is True
    assert engine.connect_calls == 0
    await leader.release()
    assert leader.is_leader is False


@pytest.mark.asyncio
async def test_worker_leader_lock_postgres_acquire_keepalive_drop_and_release() -> None:
    conn1 = _FakeConn(lock_result=True, fail_keepalive=True)
    conn2 = _FakeConn(lock_result=True, fail_keepalive=False)
    engine = _FakeEngine("postgresql", [conn1, conn2])
    leader = WorkerLeaderLock(engine)  # type: ignore[arg-type]

    assert await leader.ensure(0.0) is True
    assert leader.is_leader is True
    assert conn1.isolated_autocommit is True

    # Before 10s keepalive interval, no SELECT 1 yet
    assert await leader.ensure(5.0) is True
    assert not any("SELECT 1" in q for q in conn1.queries)

    # At 10s, keepalive fails -> drops leadership and closes conn1
    assert await leader.ensure(10.0) is False
    assert leader.is_leader is False
    assert conn1.closed is True

    # Before 5s retry interval, does not reconnect
    assert await leader.ensure(12.0) is False
    assert engine.connect_calls == 1

    # At 15s (5s after drop), re-acquires leadership on conn2
    assert await leader.ensure(15.0) is True
    assert leader.is_leader is True
    assert engine.connect_calls == 2

    await leader.release()
    assert leader.is_leader is False
    assert conn2.closed is True
    assert any("pg_advisory_unlock" in q for q in conn2.queries)


@pytest.mark.asyncio
async def test_worker_leader_lock_postgres_standby_retries_every_5s() -> None:
    conn1 = _FakeConn(lock_result=False)
    conn2 = _FakeConn(lock_result=True)
    engine = _FakeEngine("postgresql", [conn1, conn2])
    leader = WorkerLeaderLock(engine)  # type: ignore[arg-type]

    assert await leader.ensure(0.0) is False
    assert conn1.closed is True
    assert await leader.ensure(4.0) is False
    assert engine.connect_calls == 1

    assert await leader.ensure(5.0) is True
    assert leader.is_leader is True
    await leader.release()


@pytest.mark.asyncio
async def test_process_stream_messages_respects_run_autoclaim_flag() -> None:
    class FakeRedis:
        def __init__(self) -> None:
            self.autoclaim_calls = 0
            self.xreadgroup_calls = 0

        async def xautoclaim(self, *_args, **_kwargs):
            self.autoclaim_calls += 1
            return ("0-0", [])

        async def xreadgroup(self, *_args, **_kwargs):
            self.xreadgroup_calls += 1
            return []

    client = FakeRedis()
    assert await process_stream_messages(client, "worker-1", run_autoclaim=False) == 0  # type: ignore[arg-type]
    assert client.autoclaim_calls == 0
    assert client.xreadgroup_calls == 1

    assert await process_stream_messages(client, "worker-1", run_autoclaim=True) == 0  # type: ignore[arg-type]
    assert client.autoclaim_calls == 1
    assert client.xreadgroup_calls == 2
