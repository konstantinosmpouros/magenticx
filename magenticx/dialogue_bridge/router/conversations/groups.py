"""The user's own groups in the sidebar, mounted at ``/v1/conversation-groups``.

Thin: the logic is in ``engine.conversations.groups``. Every route is the
session's user's own; a group, conversation or workflow of somebody else is a
404, like one that does not exist.
"""
from fastapi import APIRouter, BackgroundTasks, Depends, Path, Query, Response, status
from fastapi_pagination import Page
from fastapi_pagination.ext.sqlalchemy import apaginate
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth.session import AuthUser, require_csrf_protection
from core.database import ConversationTable, get_db
from core.logging import get_logger, set_context
from core.security.rate_limit import conversation_groups_read_rate_limit, conversation_groups_write_rate_limit
from engine.automation.scheduled_task_views import tell_schedules
from engine.automation.workflows import get_workflow
from engine.conversations.conversations import conversation_summaries_query
from engine.conversations.groups import (
    create_group,
    delete_group,
    list_groups,
    order_groups,
    rename_group,
    set_conversation_group,
    set_workflow_group,
    tell_groups,
)
from engine.conversations.live_rows import tell_screens
from engine.conversations.runtime_reaps import drain_all_runtime_reaps
from engine.inference.channel import publish_row_removed
from schema import (
    ConversationGroupIn,
    ConversationGroupOrderIn,
    ConversationGroupOut,
    ConversationSummary,
    GroupMembershipIn,
    SidebarConversation,
)
from utils.validators import validate_convId, validate_userId

router = APIRouter()
logger = get_logger(__name__)

#: It reaches an upstream URL: the workflow routes' own alphabet.
WorkflowId = Path(..., pattern=r"^[A-Za-z0-9_-]{1,128}$")


@router.get("/{user_id}", response_model=list[ConversationGroupOut])
async def get_groups(
    user_id: str,
    current_user: AuthUser = Depends(validate_userId),
    _rl: None = Depends(conversation_groups_read_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> list[ConversationGroupOut]:
    """The user's groups, in their order."""
    set_context(user_id=user_id)
    return await list_groups(db, current_user.id)


@router.get("/{user_id}/conversations", response_model=Page[SidebarConversation])
async def get_grouped_conversations(
    user_id: str,
    current_user: AuthUser = Depends(validate_userId),
    _rl: None = Depends(conversation_groups_read_rate_limit),
    db: AsyncSession = Depends(get_db),
):
    """A page of the conversations in any of the groups, most recent first. Apart from the
    list of conversations, so an old one shows in its group before that list gets to it."""
    set_context(user_id=user_id)
    return await apaginate(db, conversation_summaries_query(current_user.id, grouped=True))


@router.post(
    "/{user_id}",
    response_model=ConversationGroupOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_csrf_protection)],
)
async def post_group(
    user_id: str,
    payload: ConversationGroupIn,
    current_user: AuthUser = Depends(validate_userId),
    _rl: None = Depends(conversation_groups_write_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> ConversationGroupOut:
    """Make a group, at the top (409 when there are as many as allowed)."""
    set_context(user_id=user_id)
    group = await create_group(db, current_user.id, payload.name)
    await tell_groups(db, current_user.id)
    logger.info("conversation_group_created", "Conversation group created", group_id=group.id)
    return ConversationGroupOut.model_validate(group)


@router.put(
    "/{user_id}/order",
    response_model=list[ConversationGroupOut],
    dependencies=[Depends(require_csrf_protection)],
)
async def put_group_order(
    user_id: str,
    payload: ConversationGroupOrderIn,
    current_user: AuthUser = Depends(validate_userId),
    _rl: None = Depends(conversation_groups_write_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> list[ConversationGroupOut]:
    """Put the groups in another order."""
    set_context(user_id=user_id)
    await order_groups(db, current_user.id, payload.groupIds)
    logger.info("conversation_groups_ordered", "Conversation groups put in order", count=len(payload.groupIds))
    return await tell_groups(db, current_user.id)


@router.patch(
    "/{user_id}/{group_id}",
    response_model=list[ConversationGroupOut],
    dependencies=[Depends(require_csrf_protection)],
)
async def patch_group(
    user_id: str,
    group_id: str,
    payload: ConversationGroupIn,
    current_user: AuthUser = Depends(validate_userId),
    _rl: None = Depends(conversation_groups_write_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> list[ConversationGroupOut]:
    """Rename a group; answers with all of them."""
    set_context(user_id=user_id)
    await rename_group(db, current_user.id, group_id, payload.name)
    logger.info("conversation_group_renamed", "Conversation group renamed", group_id=group_id)
    return await tell_groups(db, current_user.id)


@router.delete(
    "/{user_id}/{group_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_csrf_protection)],
)
async def remove_group(
    user_id: str,
    group_id: str,
    background: BackgroundTasks,
    with_conversations: bool = Query(False, alias="withConversations"),
    current_user: AuthUser = Depends(validate_userId),
    _rl: None = Depends(conversation_groups_write_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Delete a group. Its conversations and workflows go back to Recent, or with
    ``withConversations`` the conversations are deleted too (409 while one is working)."""
    set_context(user_id=user_id)
    deleted = await delete_group(db, current_user.id, group_id, with_conversations=with_conversations)
    for conversation in deleted:
        await publish_row_removed(current_user.id, conversation.id)
    await tell_schedules(db, *(conversation.scheduled_task_id for conversation in deleted))
    await tell_groups(db, current_user.id)
    if deleted:
        # Their agents-service state goes after the answer: there may be many of them.
        background.add_task(drain_all_runtime_reaps)
    logger.info("conversation_group_deleted", "Conversation group deleted", group_id=group_id,
                conversations_deleted=len(deleted))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put(
    "/{user_id}/conversations/{conversation_id}",
    response_model=ConversationSummary,
    dependencies=[Depends(require_csrf_protection)],
)
async def put_conversation_group(
    user_id: str,
    payload: GroupMembershipIn,
    _: AuthUser = Depends(validate_userId),
    conversation: ConversationTable = Depends(validate_convId),
    _rl: None = Depends(conversation_groups_write_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> ConversationSummary:
    """Put a conversation in a group, or (``groupId: null``) back in Recent."""
    await set_conversation_group(db, conversation, payload.groupId)
    logger.info("conversation_grouped", "Conversation moved to a group or out of it", group_id=payload.groupId)
    return await tell_screens(conversation)


@router.put(
    "/{user_id}/workflows/{workflow_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_csrf_protection)],
)
async def put_workflow_group(
    user_id: str,
    payload: GroupMembershipIn,
    workflow_id: str = WorkflowId,
    current_user: AuthUser = Depends(validate_userId),
    _rl: None = Depends(conversation_groups_write_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Put a workflow in a group, or back in Recent. The agents service says whose it is."""
    set_context(user_id=user_id)
    if payload.groupId is not None:
        await get_workflow(current_user.id, workflow_id)
    await set_workflow_group(db, current_user.id, workflow_id, payload.groupId)
    await tell_groups(db, current_user.id)
    logger.info("workflow_grouped", "Workflow moved to a group or out of it", workflow_id=workflow_id,
                group_id=payload.groupId)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
