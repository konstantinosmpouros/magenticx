"""Internal: an agent counting the start of its command's real work (plan 06).

Not browser-facing: gated by ``require_internal_caller`` (the service secret
the UI never holds; mTLS on the backend network) and denied at the nginx edge
(``/api/v1/internal/``). A command marked ``countsOn: "start"`` (``/research``,
``/deep-research``) is not counted per turn: its agent calls this when the
research really begins (the user started the plan), so the conversation before
it costs no run. ``204`` counted; ``429`` past the hourly limit (the same
detail as a turn's start); ``404`` for anything that is not such a command of
that agent; ``503`` when the limiter's Redis is down.
"""
from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import get_db
from core.logging import get_logger, set_context
from core.security.internal_trust import require_internal_caller
from engine.agents.command_agents import count_command_start
from schema import CommandStartIn

router = APIRouter()
logger = get_logger(__name__)


@router.post(
    "/agent-commands/start",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_internal_caller)],
    summary="Internal: count the real start of an agent command's work (its hourly limit)",
)
async def countAgentCommandStart(body: CommandStartIn, db: AsyncSession = Depends(get_db)) -> Response:
    # user_id is trusted: only internal callers reach this (secret + nginx deny),
    # and the agents service only knows the user_id the bridge gave the run.
    set_context(user_id=body.user_id)
    await count_command_start(db, body.user_id, body.agent, body.command)
    logger.info("agent_command_start_counted", "Counted an agent command's start", command=body.command)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
