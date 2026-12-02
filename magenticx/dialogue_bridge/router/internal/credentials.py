"""Internal: a live background run's MCP access bundle (plan 46 §4.6).

Not browser-facing: gated by ``require_internal_caller`` (the service secret
the UI never holds; mTLS on the backend network) and denied at the nginx edge
(``/api/v1/internal/``). The agents service's task runner and workflow Tool
node call it with ``{"user_id", "task_id"}`` or ``{"user_id",
"workflow_run_id"}``. The answer carries live credentials: it is returned
once, ``Cache-Control: no-store``, and never logged.
"""
from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import get_db
from core.logging import set_context
from core.security.internal_trust import require_internal_caller
from engine.inference.credentials import background_credentials
from schema import CredentialsRequest

router = APIRouter()


@router.post(
    "/credentials",
    dependencies=[Depends(require_internal_caller)],
    summary="Internal: the MCP access bundle of a live background task or workflow run",
)
async def post_credentials(body: CredentialsRequest, db: AsyncSession = Depends(get_db)) -> JSONResponse:
    # Built by hand, not through a response model: a model would mask the
    # header values ("**********") the agents need for this run.
    set_context(user_id=body.user_id)
    payload = await background_credentials(
        db, user_id=body.user_id, task_id=body.task_id, workflow_run_id=body.workflow_run_id
    )
    return JSONResponse(payload, headers={"Cache-Control": "no-store"})
