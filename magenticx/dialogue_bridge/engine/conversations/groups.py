"""The user's own groups in the sidebar: making them, their order, and what is in them.

A conversation or a workflow is in one group at most, or in none ("Recent").
Moving something is not using it: no date changes, so it keeps its place by
recency. Deleting a group deletes nothing else, unless its user asks for its
conversations to go with it.

Every change is told to the person's other screens over the stream their list
already follows (``engine.inference.channel``): a moved conversation as its row,
anything else as the whole list of groups, which is short.
"""
from __future__ import annotations

from fastapi import HTTPException, status
from sqlalchemy import delete, exists, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import (
    ConversationGroupTable,
    ConversationGroupWorkflowTable,
    ConversationTable,
    MessageTable,
    UserTable,
)
from core.settings import settings
from engine.conversations.runtime_reaps import remove_conversation
from engine.inference.channel import publish_groups
from schema import ConversationGroupOut


async def list_groups(db: AsyncSession, user_id: str) -> list[ConversationGroupOut]:
    """The user's groups from top to bottom, each with the ids of its workflows."""
    groups = await _in_order(db, user_id)
    workflows: dict[str, list[str]] = {}
    for workflow_id, group_id in await db.execute(
        select(ConversationGroupWorkflowTable.workflow_id, ConversationGroupWorkflowTable.group_id)
        .where(ConversationGroupWorkflowTable.user_id == user_id)
        .order_by(ConversationGroupWorkflowTable.workflow_id)
    ):
        workflows.setdefault(group_id, []).append(workflow_id)
    return [
        ConversationGroupOut.model_validate(group).model_copy(update={"workflowIds": workflows.get(group.id, [])})
        for group in groups
    ]


async def tell_groups(db: AsyncSession, user_id: str) -> list[ConversationGroupOut]:
    """Tell the owner's screens of their groups as they now are, and return them."""
    groups = await list_groups(db, user_id)
    await publish_groups(user_id, groups)
    return groups


async def create_group(db: AsyncSession, user_id: str, name: str) -> ConversationGroupTable:
    """A new, empty group above the others; 409 when the user has as many as allowed."""
    await _lock_user(db, user_id)
    count, top = (
        await db.execute(
            select(func.count(), func.min(ConversationGroupTable.position))
            .where(ConversationGroupTable.user_id == user_id)
        )
    ).one()
    limit = settings.conversations.max_groups
    if count >= limit:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"You can have up to {limit} groups. Delete one first.",
        )
    group = ConversationGroupTable(user_id=user_id, name=name, position=0 if top is None else top - 1)
    db.add(group)
    await db.commit()
    return group


async def rename_group(db: AsyncSession, user_id: str, group_id: str, name: str) -> None:
    """Give one of the user's groups another name."""
    group = await _own_group(db, user_id, group_id)
    group.name = name
    await db.commit()


async def delete_group(db: AsyncSession, user_id: str, group_id: str, *, with_conversations: bool = False) -> list[str]:
    """Delete a group; what is left of it, conversations (archived ones too) and workflows, is in none after it.

    ``with_conversations`` deletes the conversations the sidebar shows in it, for
    good, and returns their ids: not a pinned or an archived one, which the user
    does not see there. ``409``, with nothing deleted, while one of them is
    writing an answer. The caller drains the reaps.
    """
    group = await _own_group(db, user_id, group_id)
    deleted: list[str] = []
    if with_conversations:
        shown = list(await db.scalars(
            select(ConversationTable)
            .where(
                ConversationTable.group_id == group_id,
                ConversationTable.user_id == user_id,
                ConversationTable.is_pinned.is_(False),
                ConversationTable.is_archived.is_(False),
            )
            .with_for_update()
        ))
        deleted = [conversation.id for conversation in shown]
        if await _is_answering(db, deleted):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="A chat in this group is still working. Wait for it to finish, or stop it first.",
            )
        for conversation in shown:
            await remove_conversation(db, user_id, conversation)
    await db.execute(
        update(ConversationTable)
        .where(ConversationTable.group_id == group_id)
        .values(group_id=None, **_DATES_KEPT)
        .execution_options(synchronize_session=False)
    )
    await db.execute(
        delete(ConversationGroupWorkflowTable).where(ConversationGroupWorkflowTable.group_id == group_id)
    )
    await db.delete(group)
    await db.commit()
    return deleted


async def order_groups(db: AsyncSession, user_id: str, group_ids: list[str]) -> None:
    """Put the groups in this order.

    An id that is not one of the user's groups is passed over, and a group not
    named goes above: both are what another device did meanwhile (deleted one,
    made one).
    """
    await _lock_user(db, user_id)
    groups = await _in_order(db, user_id)
    place = {group_id: index for index, group_id in reversed(list(enumerate(group_ids)))}
    for position, group in enumerate(sorted(groups, key=lambda group: place.get(group.id, -1))):
        group.position = position
    await db.commit()


async def set_conversation_group(db: AsyncSession, conv: ConversationTable, group_id: str | None) -> None:
    """Put a conversation in one of its owner's groups, or in none.

    Only one with a row of its own in the sidebar: a nested conversation is
    where its parent is. A pinned one may: it shows there once it is unpinned.
    """
    if group_id is not None:
        if conv.is_private or conv.is_archived or conv.nested_parent_id is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Only conversations in your chat history can be put in a group.",
            )
        await _own_group(db, conv.user_id, group_id)
    await db.execute(
        update(ConversationTable)
        .where(ConversationTable.id == conv.id)
        .values(group_id=group_id, **_DATES_KEPT)
        .execution_options(synchronize_session=False)
    )
    await db.commit()
    await db.refresh(conv, attribute_names=["group_id", "updated_at", "last_message_at", "agent"])


async def set_workflow_group(db: AsyncSession, user_id: str, workflow_id: str, group_id: str | None) -> None:
    """Put a workflow in one of the user's groups, or in none. The caller checked whose workflow it is."""
    if group_id is None:
        await forget_workflow(db, user_id, workflow_id)
        return
    # One at a time per user, so two moves of one workflow cannot both insert it.
    await _lock_user(db, user_id)
    await _own_group(db, user_id, group_id)
    row = await db.get(ConversationGroupWorkflowTable, workflow_id)
    if row is None:
        db.add(ConversationGroupWorkflowTable(workflow_id=workflow_id, user_id=user_id, group_id=group_id))
    else:
        row.group_id = group_id
    await db.commit()


async def forget_workflow(db: AsyncSession, user_id: str, workflow_id: str) -> None:
    """Take a workflow out of its group: the user did, or it was deleted."""
    await db.execute(
        delete(ConversationGroupWorkflowTable).where(
            ConversationGroupWorkflowTable.workflow_id == workflow_id,
            ConversationGroupWorkflowTable.user_id == user_id,
        )
    )
    await db.commit()


#: Set to themselves, or the columns' ``onupdate`` would count the change as activity.
_DATES_KEPT = {
    "updated_at": ConversationTable.updated_at,
    "last_message_at": ConversationTable.last_message_at,
}


async def _in_order(db: AsyncSession, user_id: str) -> list[ConversationGroupTable]:
    return list(
        (
            await db.execute(
                select(ConversationGroupTable)
                .where(ConversationGroupTable.user_id == user_id)
                .order_by(ConversationGroupTable.position, ConversationGroupTable.created_at.desc(), ConversationGroupTable.id)
            )
        ).scalars()
    )


async def _is_answering(db: AsyncSession, conversation_ids: list[str]) -> bool:
    """Whether an answer is being written in one of these, or in one nested under them."""
    return bool(await db.scalar(select(
        exists().where(
            MessageTable.conversation_id == ConversationTable.id,
            MessageTable.streaming_status.in_(("queued", "running")),
            or_(
                ConversationTable.id.in_(conversation_ids),
                ConversationTable.nested_parent_id.in_(conversation_ids),
            ),
        )
    )))


async def _own_group(db: AsyncSession, user_id: str, group_id: str) -> ConversationGroupTable:
    """One of the user's groups, locked so it cannot be deleted under the change; 404 for any other."""
    group = await db.scalar(
        select(ConversationGroupTable)
        .where(ConversationGroupTable.id == group_id, ConversationGroupTable.user_id == user_id)
        .with_for_update()
    )
    if group is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Group not found.")
    return group


async def _lock_user(db: AsyncSession, user_id: str) -> None:
    """Serialise this user's changes on their ``users`` row, as a pin does for its cap."""
    await db.execute(select(UserTable.id).where(UserTable.id == user_id).with_for_update())
