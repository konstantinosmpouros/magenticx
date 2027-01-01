"""Internal (service-to-service) endpoints of an agent's schedule tools.

Gated like the other internal routes (``require_internal_caller``, and blocked
at the nginx edge), and each call again by ``calling_run``: only the agent of an
answer being written now, in an ordinary chat with its user. All under the
conversation it answers in, as the agent's other tools on its user's things.
"""
from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import get_db
from core.logging import get_logger, set_context
from core.security.internal_trust import require_internal_caller
from engine.automation.agent_schedules import create_for_agent, delete_for_agent, list_for_agent, update_for_agent
from engine.automation.scheduled_task_views import tell_schedules
from engine.conversations.manage import calling_run
from engine.inference.channel import publish_scheduled_task_removed
from schema import (
    AgentScheduleCreateIn,
    AgentScheduleOut,
    AgentSchedulesDeletedOut,
    AgentSchedulesDeleteIn,
    AgentSchedulesIn,
    AgentSchedulesOut,
    AgentScheduleUpdateIn,
)

router = APIRouter(
    prefix="/conversations/{conversation_id}/schedules", dependencies=[Depends(require_internal_caller)]
)
logger = get_logger(__name__)


@router.post("/list", response_model=AgentSchedulesOut, summary="Internal: the agent lists its user's schedules")
async def listSchedulesForAgent(
    conversation_id: str, body: AgentSchedulesIn, db: AsyncSession = Depends(get_db)
) -> AgentSchedulesOut:
    set_context(user_id=body.user_id, conversation_id=conversation_id)
    await calling_run(db, body.user_id, conversation_id, body.run_id)
    return await list_for_agent(db, body.user_id, body.id)


@router.post(
    "/create",
    response_model=AgentScheduleOut,
    status_code=status.HTTP_201_CREATED,
    summary="Internal: the agent creates a schedule its user approved",
)
async def createScheduleForAgent(
    conversation_id: str, body: AgentScheduleCreateIn, db: AsyncSession = Depends(get_db)
) -> AgentScheduleOut:
    set_context(user_id=body.user_id, conversation_id=conversation_id)
    # Locked: the calls of one answer are counted one after the other.
    run, _ = await calling_run(db, body.user_id, conversation_id, body.run_id, lock=True)
    created = await create_for_agent(db, body.user_id, run, body)
    logger.info("schedule_created_by_agent", "An agent created a schedule for its user", task_id=created.id,
                run_id=body.run_id)
    await tell_schedules(db, created.id)
    return created


@router.post("/update", response_model=AgentScheduleOut, summary="Internal: the agent changes a schedule its user approved")
async def updateScheduleForAgent(
    conversation_id: str, body: AgentScheduleUpdateIn, db: AsyncSession = Depends(get_db)
) -> AgentScheduleOut:
    set_context(user_id=body.user_id, conversation_id=conversation_id)
    await calling_run(db, body.user_id, conversation_id, body.run_id)
    updated = await update_for_agent(db, body.user_id, body)
    logger.info("schedule_updated_by_agent", "An agent changed its user's schedule", task_id=updated.id,
                run_id=body.run_id)
    await tell_schedules(db, updated.id)
    return updated


@router.post(
    "/delete", response_model=AgentSchedulesDeletedOut, summary="Internal: the agent deletes schedules its user approved"
)
async def deleteSchedulesForAgent(
    conversation_id: str, body: AgentSchedulesDeleteIn, db: AsyncSession = Depends(get_db)
) -> AgentSchedulesDeletedOut:
    set_context(user_id=body.user_id, conversation_id=conversation_id)
    await calling_run(db, body.user_id, conversation_id, body.run_id)
    outcome = await delete_for_agent(db, body.user_id, body.schedules)
    for gone in outcome.done:
        await publish_scheduled_task_removed(body.user_id, gone.id)
    logger.info("schedules_deleted_by_agent", "An agent deleted its user's schedules", deleted=len(outcome.done),
                skipped=len(outcome.skipped), run_id=body.run_id)
    return outcome
