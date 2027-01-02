from router.account.auth import router as auth_router
from router.account.account_choice import router as account_choice_router
from router.account.app_sign_in import router as app_sign_in_router
from router.account.devices import router as devices_router
from router.account.notifications import router as notifications_router
from router.account.sign_in_methods import router as sign_in_methods_router
from router.product.problems import router as problems_router
from router.product.release import router as app_release_router
from router.agents.catalog import router as catalog_router
from router.agents.user_agents import router as user_agents_router
from router.agents.tools import router as agent_tools_router
from router.agents.model_choice import router as model_choice_router
from router.account.providers import router as providers_router
from router.agents.mcp_servers import router as mcp_servers_router
from router.agents.mcp_oauth import router as mcp_oauth_router
from router.inference.runs import router as inference_router
from router.account.preferences import router as preferences_router
from router.conversations.conversations import router as conversations_router
from router.conversations.groups import router as conversation_groups_router
from router.documents.documents import router as documents_router
from router.documents.comments import router as document_comments_router
from router.documents.suggestions import router as document_suggestions_router
from router.account.account import router as account_router
from router.agents.commands import router as commands_router
from router.account.export import router as export_router
from router.conversations.favicons import router as favicons_router
from router.conversations.remote_images import router as remote_images_router
from router.conversations.live_pages import router as live_pages_router
from router.conversations.messages import router as messages_router
from router.conversations.attachments import router as attachments_router
from router.conversations.sharing import router as shared_conv_router
from router.inference.speech import router as speech_router
from router.conversations.search import router as search_router
from router.inference.voice_agent import router as voice_agent_router
from router.agents.skills import router as skills_router
from router.agents.memories import router as memories_router
from router.automation.scheduled_tasks import router as scheduled_tasks_router
from router.inference.tasks import conversation_router as conversation_tasks_router
from router.inference.tasks import router as tasks_router
from router.account.usage import router as usage_router
from router.automation.workflows import router as workflows_router
from router.automation.workflows import runs_router as workflow_runs_router
from router.internal.agent_commands import router as internal_agent_commands_router
from router.internal.conversations import router as internal_conversations_router
from router.internal.credentials import router as internal_credentials_router
from router.internal.memory import router as internal_memory_router
from router.internal.schedules import router as internal_schedules_router

__all__ = [
    "account_choice_router",
    "app_release_router",
    "app_sign_in_router",
    "agent_tools_router",
    "attachments_router",
    "auth_router",
    "devices_router",
    "notifications_router",
    "problems_router",
    "sign_in_methods_router",
    "catalog_router",
    "conversation_tasks_router",
    "conversations_router",
    "conversation_groups_router",
    "documents_router",
    "document_comments_router",
    "document_suggestions_router",
    "account_router",
    "commands_router",
    "export_router",
    "favicons_router",
    "live_pages_router",
    "remote_images_router",
    "inference_router",
    "internal_agent_commands_router",
    "internal_conversations_router",
    "internal_credentials_router",
    "internal_memory_router",
    "internal_schedules_router",
    "mcp_oauth_router",
    "mcp_servers_router",
    "memories_router",
    "messages_router",
    "model_choice_router",
    "preferences_router",
    "providers_router",
    "scheduled_tasks_router",
    "search_router",
    "shared_conv_router",
    "skills_router",
    "tasks_router",
    "speech_router",
    "usage_router",
    "user_agents_router",
    "voice_agent_router",
    "workflow_runs_router",
    "workflows_router",
]
