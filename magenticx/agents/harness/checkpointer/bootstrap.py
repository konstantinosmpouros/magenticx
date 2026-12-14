"""Startup bootstrap for the durable LangGraph checkpointer.

Owns the lifespan step that stands the checkpointer up: opening the long-lived
psycopg pool + wiring the shared ``AsyncPostgresSaver`` into the process-wide
accessor (``store.set_checkpointer``). The ``agent_runtime`` database itself is
made by the one-shot ``setup`` job, as ``agents_app``'s own: that role may not create
databases or reach the ``postgres`` maintenance DB. Lives here — next to the
store and fork helpers — so everything checkpointer-shaped is in one package;
``main._lifespan`` just calls :func:`init_durable_checkpointer`.
"""
import os

from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool
from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
from langgraph.checkpoint.serde.encrypted import EncryptedSerializer
from fastapi import FastAPI

from core.settings import settings
from core.logging import get_logger
from harness.checkpointer.store import set_checkpointer
from harness.memory.pool import set_memory_pool
from harness.agent_registry.store import AgentDefinitionStore
from harness.conversation_files import ConversationFileStore
from harness.sources import ConversationSourceStore
from harness.skill_registry.store import SkillStore
from harness.memory.store import AgentMemoryStore
from harness.workflows.snapshots import WorkflowTestStore
from harness.workflows.store import WorkflowStore
from harness.filesystem import BranchScratchStore

logger = get_logger(__name__)

_AES_KEY_LENGTHS = (16, 24, 32)


def build_checkpoint_serde(aes_key: str) -> EncryptedSerializer | None:
    """The checkpoint serializer for ``aes_key``, or ``None`` for no encryption.

    The key goes to the serializer directly as its UTF-8 bytes — exactly what
    LangGraph derives from the ``LANGGRAPH_AES_KEY`` env var — so blobs written
    before plan 48 decrypt unchanged. It is never put in ``os.environ``: the
    process environment is readable by every child process and by anything that
    dumps it, and the key (possibly unwrapped from KMS at boot) must live only in
    this process's memory.
    """
    if not aes_key:
        return None
    raw = aes_key.encode("utf-8")
    # The env path validated the length; the key= path does not, so keep the
    # check here or a bad key would only fail on the first checkpoint write.
    if len(raw) not in _AES_KEY_LENGTHS:
        raise ValueError("LANGGRAPH_AES_KEY must be 16, 24, or 32 bytes long.")
    return EncryptedSerializer.from_pycryptodome_aes(key=raw)


async def init_durable_checkpointer(app: FastAPI) -> None:
    """Open the persistent psycopg pool and wire the shared AsyncPostgresSaver.

    The pool is long-lived and shared across all requests; each request selects
    its thread via ``run_config.configurable.thread_id``. The pool is parked on
    ``app.state.checkpointer_pool`` so the lifespan can close it on shutdown.
    """
    cfg = settings.checkpointer

    # The langgraph lib reads this from the environment; mirror the setting so a
    # missing compose env can't silently disable the strict allow-list.
    if cfg.strict_msgpack:
        os.environ.setdefault("LANGGRAPH_STRICT_MSGPACK", "true")

    conn_kwargs = {
        "autocommit": True,           # required: setup() + CREATE INDEX CONCURRENTLY
        "row_factory": dict_row,      # required: reads must be dict rows
        "prepare_threshold": None,    # pgbouncer-safe; no server-side prepared stmts
        # TCP keepalives: the Swarm overlay network on Dennis silently drops TCP
        # flows idle for ~15 min, leaving pooled connections half-dead ("SSL
        # SYSCALL error: EOF detected" on first use). Probing every 5 idle
        # minutes keeps the flow tracked and detects dead peers early.
        "keepalives": 1,
        "keepalives_idle": 300,
        "keepalives_interval": 30,
        "keepalives_count": 3,
    }
    pool = AsyncConnectionPool(
        conninfo=cfg.url.get_secret_value(),
        min_size=cfg.pool_min_size,
        max_size=cfg.pool_max_size,
        max_idle=cfg.pool_max_idle,
        timeout=cfg.pool_timeout,
        open=False,
        kwargs=conn_kwargs,
        # Health-check connections at checkout (the psycopg_pool equivalent of
        # the bridge engine's pool_pre_ping): a connection that died while idle
        # is discarded and replaced instead of surfacing an OperationalError.
        check=AsyncConnectionPool.check_connection,
    )
    await pool.open()
    await pool.wait()
    app.state.checkpointer_pool = pool

    # Agent memory lives in this same database, so it borrows this pool rather
    # than opening a second one for one table — same credentials, same
    # keepalives, same checkout health check. Installed before the memory table
    # is created because the store reads the pool from the accessor.
    set_memory_pool(pool)
    if cfg.setup_on_startup:
        await AgentMemoryStore(pool).setup()
        # Skills share the same database and the same reasoning: the agents
        # service is their consumer, so it owns the store and the mount is a
        # virtual route over it rather than a per-user directory tree.
        await SkillStore(pool).setup()
        # Agent definitions, for the same reason again: the definition is read
        # on every run to build the agent and mount `/reference/`, so the
        # consumer owns it. Only the catalog row (id, name, is_active) stays in
        # `chat_db`, where the bridge lists and routes agents without a hop.
        await AgentDefinitionStore(pool).setup()
        # A conversation's files (plan 36): the agent reads and writes them on
        # nearly every tool call, so they are local SQL on this pool, not a
        # hop to the bridge.
        await ConversationFileStore(pool).setup()
        # A conversation's sources (plan 42): written on every search tool call,
        # read when the conversation loads — same reasoning, same pool.
        await ConversationSourceStore(pool).setup()
        # Workflow definitions, versions and persisted state: compiled and run
        # here, so — the same rule again — stored here.
        await WorkflowStore(pool).setup()
        # Test snapshots and pinned outputs (plan 50 R7) hang off the
        # definitions, so they are set up after them.
        await WorkflowTestStore(pool).setup()
        # The branch scratch store (plan 41 §3.7): the default `/` route, shared
        # by the orchestrator and every background task of its branch.
        await BranchScratchStore(pool).setup()

    serde = build_checkpoint_serde(cfg.aes_key.get_secret_value())

    if cfg.setup_on_startup:
        # Serialize concurrent multi-replica setup() (the index migrations use
        # CREATE INDEX CONCURRENTLY, which can't run in a txn block and would
        # collide). Single-replica today, so this is belt-and-suspenders.
        async with pool.connection() as conn:
            await conn.execute("SELECT pg_advisory_lock(hashtext('langgraph_setup'))")
            try:
                await AsyncPostgresSaver(conn).setup()
            finally:
                await conn.execute("SELECT pg_advisory_unlock(hashtext('langgraph_setup'))")

    checkpointer = AsyncPostgresSaver(pool) if serde is None else AsyncPostgresSaver(pool, serde=serde)
    app.state.checkpointer = checkpointer
    set_checkpointer(checkpointer)
    logger.info(
        "checkpointer_initialized",
        "Durable AsyncPostgresSaver initialized",
        encrypted=serde is not None,
        setup_ran=cfg.setup_on_startup,
        pool_max_size=cfg.pool_max_size,
    )
