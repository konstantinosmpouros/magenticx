from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, status
from fastapi_pagination import Page
from fastapi_pagination.ext.sqlalchemy import apaginate
from core.logging import get_logger, set_context
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth.session import AuthUser, require_csrf_protection
from core.database import ScheduledTaskTable, get_db
from core.security.rate_limit import inference_rate_limit
from schema import ScheduledTaskCreate, ScheduledTaskOut, ScheduledTaskRunOut, ScheduledTaskUpdate
from utils.validators import validate_userId
from engine.automation.scheduled_task_views import scheduled_tasks_out, task_run_out, task_runs_query
from engine.automation.scheduled_tasks import (
    create_scheduled_task,
    delete_scheduled_task,
    get_scheduled_task,
    list_scheduled_tasks_for_user,
    run_scheduled_task_now,
    update_scheduled_task,
)
from engine.conversations.runtime_reaps import drain_all_runtime_reaps
from engine.inference.channel import publish_row_removed, publish_scheduled_task, publish_scheduled_task_removed


router = APIRouter()
logger = get_logger(__name__)


async def _own_task(db: AsyncSession, user_id: str, task_id: str, *, lock: bool = False) -> ScheduledTaskTable:
    """One of the user's tasks; 404 for any other."""
    task = await get_scheduled_task(db, user_id, task_id, lock=lock)
    if task is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Scheduled task not found.")
    return task


async def _tell(db: AsyncSession, task: ScheduledTaskTable) -> ScheduledTaskOut:
    """Tell the person's other screens of this task, and return it as the routes answer it."""
    [out] = await scheduled_tasks_out(db, [task])
    await publish_scheduled_task(task.user_id, out)
    return out


@router.get(
    "/{user_id}",
    response_model=list[ScheduledTaskOut],
    status_code=status.HTTP_200_OK,
    summary="List the user's scheduled tasks with live run status",
)
async def listScheduledTasks(
    user_id: str,
    current_user: AuthUser = Depends(validate_userId),
    db: AsyncSession = Depends(get_db),
) -> list[ScheduledTaskOut]:
    """Return every scheduled task the user owns, each with the conversation of its
    newest run as it is now, so a running one shows up immediately."""
    set_context(user_id=user_id)
    tasks = await list_scheduled_tasks_for_user(db, current_user.id)
    return await scheduled_tasks_out(db, tasks)


@router.post(
    "/{user_id}",
    response_model=ScheduledTaskOut,
    status_code=status.HTTP_201_CREATED,
    summary="Create a scheduled task",
)
async def createScheduledTask(
    user_id: str,
    payload: ScheduledTaskCreate,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    db: AsyncSession = Depends(get_db),
) -> ScheduledTaskOut:
    set_context(user_id=user_id)
    task = await create_scheduled_task(db, current_user, payload)
    logger.info(
        "scheduled_task_created",
        "Scheduled task created",
        task_id=task.id,
        schedule_kind=task.schedule_kind,
        target_mode=task.target_mode,
    )
    return await _tell(db, task)


@router.patch(
    "/{user_id}/{task_id}",
    response_model=ScheduledTaskOut,
    status_code=status.HTTP_200_OK,
    summary="Update any field of a scheduled task (pause/resume, title, prompt, agent, target, approval mode, limits, cadence)",
)
async def updateScheduledTask(
    user_id: str,
    task_id: str,
    payload: ScheduledTaskUpdate,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    db: AsyncSession = Depends(get_db),
) -> ScheduledTaskOut:
    set_context(user_id=user_id)
    task = await _own_task(db, current_user.id, task_id)
    task = await update_scheduled_task(db, task, payload)
    logger.info("scheduled_task_updated", "Scheduled task updated", task_id=task.id, status=task.status)
    return await _tell(db, task)


@router.post(
    "/{user_id}/{task_id}/run",
    response_model=ScheduledTaskRunOut,
    status_code=status.HTTP_201_CREATED,
    summary="Run a scheduled task now",
)
async def runScheduledTask(
    user_id: str,
    task_id: str,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    # It starts an answer, so it counts with the others the user starts.
    _rate_limited: None = Depends(inference_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> ScheduledTaskRunOut:
    """Start a run by hand, also of a paused or finished task; its schedule goes on as it was.

    ``409`` while its previous run or its conversation is still going, and what a
    run start answers when the agent's provider cannot be used.
    """
    set_context(user_id=user_id)
    task = await _own_task(db, current_user.id, task_id, lock=True)
    run = await run_scheduled_task_now(db, task)
    logger.info("scheduled_task_run_by_hand", "Scheduled task run by hand", task_id=task_id, run_id=run.messageId)
    return run


@router.get(
    "/{user_id}/{task_id}/runs",
    response_model=Page[ScheduledTaskRunOut],
    status_code=status.HTTP_200_OK,
    summary="List a scheduled task's runs, newest first",
)
async def listScheduledTaskRuns(
    user_id: str,
    task_id: str,
    current_user: AuthUser = Depends(validate_userId),
    db: AsyncSession = Depends(get_db),
):
    """A page of its runs, by the clock and by hand, those that could not start among them."""
    set_context(user_id=user_id)
    task = await _own_task(db, current_user.id, task_id)
    return await apaginate(
        db, task_runs_query(task.id), transformer=lambda rows: [task_run_out(row) for row in rows]
    )


@router.delete(
    "/{user_id}/{task_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete a scheduled task",
)
async def deleteScheduledTask(
    user_id: str,
    task_id: str,
    background: BackgroundTasks,
    with_conversations: bool = Query(False),
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    db: AsyncSession = Depends(get_db),
):
    """Delete a task. Its conversations become ordinary ones, or with ``with_conversations``
    they are deleted too (409 while one is working)."""
    set_context(user_id=user_id)
    task = await _own_task(db, current_user.id, task_id, lock=True)
    deleted = await delete_scheduled_task(db, task, with_conversations=with_conversations)
    for conversation_id in deleted:
        await publish_row_removed(user_id, conversation_id)
    await publish_scheduled_task_removed(user_id, task_id)
    if deleted:
        # Their agents-service state goes after the answer: there may be many of them.
        background.add_task(drain_all_runtime_reaps)
    logger.info("scheduled_task_deleted", "Scheduled task deleted", task_id=task_id,
                conversations_deleted=len(deleted))
    return
