"""Internal (service-to-service) endpoints over a conversation's uploads.

**Not** browser-facing: gated by `require_internal_caller` (the service secret,
`INTERNAL_SERVICE_SECRET`, which the UI never holds) AND blocked at the nginx edge (`/api/v1/internal/`), so only the
agents service — reaching the bridge directly on the `backend` network — can
call them. They back the agent's read-only ``/conversation/input/`` folder
(plan 36): the uploads stay here, and the agent reads them on demand — only
those on the branch of the message the run answers (``message_id``). And the
steering claim (SSE plan, phase 5): a run takes the message the user sent
while it worked. And what an agent does with its user's conversations (plan 57):
start one, list, rename, pin and archive them, and see what that user has set up.
And what it tells their phones while it works (``notify_user``), and the
workflows it builds for them: what a step may use, a test of one step, the check before they are asked,
and what their approval does.
"""
from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import get_db
from core.logging import get_logger, set_context
from core.security.internal_trust import require_internal_caller
from schema import (
    AgentCallIn,
    AgentConversationsIn,
    AgentConversationsOut,
    ConversationsChangeIn,
    ConversationsChangeOut,
    InputFilesOut,
    InterjectionClaimIn,
    InterjectionsOut,
    NotifyUserIn,
    NotifyUserOut,
    StartConversationIn,
    StartedConversationOut,
    UserSetupOut,
    WorkflowCheckIn,
    WorkflowCheckOut,
    WorkflowOptionsOut,
    WorkflowPublishIn,
    WorkflowPublishOut,
    WorkflowStepTestIn,
    WorkflowStepTestOut,
)
from engine.account.setup_overview import setup_for_agent
from engine.automation.workflow_approval import check_workflow, publish_approved
from engine.automation.workflow_builds import workflow_options
from engine.automation.workflow_step_tests import run_step_test
from engine.conversations.live_rows import tell_screens
from engine.inference.channel import publish_conversations
from engine.inference.runs.manager import inference_run_manager
from engine.inference.started_conversations import start_conversation
from engine.inference.steering import claim_interjection
from engine.notifications.from_agent import notify_from_agent
from engine.conversations.manage import calling_run, change_for_agent, list_for_agent
from engine.conversations.inputs import (
    conversation_is_owned,
    list_input_files,
    read_input_file,
)

router = APIRouter(prefix="/conversations", dependencies=[Depends(require_internal_caller)])
logger = get_logger(__name__)


@router.get(
    "/{conversation_id}/input-files",
    response_model=InputFilesOut,
    summary="Internal: a conversation's uploads, as the agent's input folder lists them",
)
async def listInputFiles(
    conversation_id: str,
    user_id: str = Query(min_length=1),
    message_id: str = Query(min_length=1, max_length=64),
    db: AsyncSession = Depends(get_db),
) -> InputFilesOut:
    set_context(user_id=user_id, conversation_id=conversation_id)
    if not await conversation_is_owned(db, conversation_id, user_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Conversation not found.")
    files = await list_input_files(db, conversation_id, user_id, message_id)
    logger.info("input_files_listed", "Listed a conversation's uploads for the agent", files=len(files))
    return InputFilesOut.model_validate({"files": files})


@router.get(
    "/{conversation_id}/input-files/{attachment_id}",
    summary="Internal: one upload's bytes (at most the 25 MB upload cap, so sent whole)",
)
async def readInputFile(
    conversation_id: str,
    attachment_id: str,
    user_id: str = Query(min_length=1),
    message_id: str = Query(min_length=1, max_length=64),
    db: AsyncSession = Depends(get_db),
) -> Response:
    set_context(user_id=user_id, conversation_id=conversation_id)
    data = await read_input_file(db, conversation_id, user_id, message_id, attachment_id)
    if data is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Upload not found.")
    return Response(content=data, media_type="application/octet-stream")


@router.post(
    "/{conversation_id}/interjection/claim",
    response_model=InterjectionsOut,
    responses={204: {"description": "Nothing waits for this run to read."}},
    summary="Internal: a run claims the messages the user sent while it worked (steering)",
)
async def claimInterjection(
    conversation_id: str,
    body: InterjectionClaimIn,
    db: AsyncSession = Depends(get_db),
) -> InterjectionsOut | Response:
    set_context(user_id=body.user_id, conversation_id=conversation_id)
    claimed = await claim_interjection(
        db, conversation_id=conversation_id, user_id=body.user_id, run_id=body.run_id
    )
    if not claimed:
        return Response(status_code=status.HTTP_204_NO_CONTENT)
    return InterjectionsOut(messages=claimed)


@router.post(
    "/{conversation_id}/start",
    response_model=StartedConversationOut,
    status_code=status.HTTP_201_CREATED,
    summary="Internal: the agent starts a conversation nested under the one it answers in",
)
async def startConversationForAgent(
    conversation_id: str,
    body: StartConversationIn,
    db: AsyncSession = Depends(get_db),
) -> StartedConversationOut:
    set_context(user_id=body.user_id, conversation_id=conversation_id)
    return await start_conversation(db, conversation_id, body)


@router.post(
    "/{conversation_id}/notify",
    response_model=NotifyUserOut,
    summary="Internal: the agent notifies its user's phones while it works",
)
async def notifyUserForAgent(
    conversation_id: str,
    body: NotifyUserIn,
    db: AsyncSession = Depends(get_db),
) -> NotifyUserOut:
    set_context(user_id=body.user_id, conversation_id=conversation_id)
    outcome = await notify_from_agent(db, conversation_id, body)
    await db.commit()
    # The outcome only: what the agent wrote is never logged.
    logger.info("agent_notification", "An agent asked to notify its user", run_id=body.run_id, outcome=outcome.status)
    return outcome


@router.post(
    "/{conversation_id}/list",
    response_model=AgentConversationsOut,
    summary="Internal: the agent lists its user's conversations (titles and dates, never content)",
)
async def listConversationsForAgent(
    conversation_id: str,
    body: AgentConversationsIn,
    db: AsyncSession = Depends(get_db),
) -> AgentConversationsOut:
    set_context(user_id=body.user_id, conversation_id=conversation_id)
    await calling_run(db, body.user_id, conversation_id, body.run_id)
    return await list_for_agent(db, body.user_id, conversation_id, body, paused_runs=inference_run_manager.paused_run_ids())


@router.post(
    "/{conversation_id}/setup",
    response_model=UserSetupOut,
    summary="Internal: the agent sees what its user has set up (names and states, never a key)",
)
async def userSetupForAgent(
    conversation_id: str,
    body: AgentCallIn,
    db: AsyncSession = Depends(get_db),
) -> UserSetupOut:
    set_context(user_id=body.user_id, conversation_id=conversation_id)
    await calling_run(db, body.user_id, conversation_id, body.run_id)
    return await setup_for_agent(db, body.user_id)


@router.post(
    "/{conversation_id}/workflow-options",
    response_model=WorkflowOptionsOut,
    summary="Internal: the agents and models a workflow the agent builds may use",
)
async def workflowOptionsForAgent(
    conversation_id: str,
    body: AgentCallIn,
    db: AsyncSession = Depends(get_db),
) -> WorkflowOptionsOut:
    set_context(user_id=body.user_id, conversation_id=conversation_id)
    return await workflow_options(db, conversation_id, body)


@router.post(
    "/{conversation_id}/workflow-test",
    response_model=WorkflowStepTestOut,
    summary="Internal: run one step of a workflow the agent is building, and answer when it ends",
)
async def testWorkflowStepForAgent(
    conversation_id: str,
    body: WorkflowStepTestIn,
    db: AsyncSession = Depends(get_db),
) -> WorkflowStepTestOut:
    set_context(user_id=body.user_id, conversation_id=conversation_id)
    return await run_step_test(db, conversation_id, body)


@router.post(
    "/{conversation_id}/workflow-check",
    response_model=WorkflowCheckOut,
    summary="Internal: what stands in the way of a workflow, before its user is asked to approve it",
)
async def checkWorkflowForAgent(
    conversation_id: str,
    body: WorkflowCheckIn,
    db: AsyncSession = Depends(get_db),
) -> WorkflowCheckOut:
    set_context(user_id=body.user_id, conversation_id=conversation_id)
    return await check_workflow(db, conversation_id, body)


@router.post(
    "/{conversation_id}/workflow-publish",
    response_model=WorkflowPublishOut,
    summary="Internal: the user approved the workflow: save it and make it live",
)
async def publishWorkflowForAgent(
    conversation_id: str,
    body: WorkflowPublishIn,
    db: AsyncSession = Depends(get_db),
) -> WorkflowPublishOut:
    set_context(user_id=body.user_id, conversation_id=conversation_id)
    return await publish_approved(db, conversation_id, body)


@router.post(
    "/{conversation_id}/change",
    response_model=ConversationsChangeOut,
    summary="Internal: the agent renames, pins or archives some of its user's conversations",
)
async def changeConversationsForAgent(
    conversation_id: str,
    body: ConversationsChangeIn,
    db: AsyncSession = Depends(get_db),
) -> ConversationsChangeOut:
    set_context(user_id=body.user_id, conversation_id=conversation_id)
    await calling_run(db, body.user_id, conversation_id, body.run_id)
    outcome, rows = await change_for_agent(db, body.user_id, conversation_id, body)
    logger.info("conversations_changed_by_agent", "An agent changed its user's conversations",
                action=body.action, changed=len(outcome.done), skipped=len(outcome.skipped))
    if rows:
        await publish_conversations(conversation_id, [await tell_screens(row) for row in rows])
    return outcome
