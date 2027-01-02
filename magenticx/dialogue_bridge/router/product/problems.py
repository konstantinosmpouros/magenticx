"""Report a bug. Mounted at ``/v1/problems``."""
from __future__ import annotations

from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth.session import AuthUser, require_csrf_protection
from core.database import get_db
from core.security.rate_limit import problem_report_rate_limit
from engine.product.problems import report_problem
from schema import ProblemReportCreated, ProblemReportIn
from utils.validators import validate_userId

router = APIRouter()


@router.post("/{user_id}", response_model=ProblemReportCreated, status_code=status.HTTP_201_CREATED)
async def post_problem(
    user_id: str,
    payload: ProblemReportIn,
    _: AuthUser = Depends(validate_userId),
    __: None = Depends(require_csrf_protection),
    ___: None = Depends(problem_report_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> ProblemReportCreated:
    """Keep what the person says is wrong with the product."""
    return ProblemReportCreated(id=await report_problem(db, user_id, payload))
