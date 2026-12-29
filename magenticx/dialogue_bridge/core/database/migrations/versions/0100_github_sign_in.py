"""GitHub is connected with the user's own sign-in, not a pasted key

Revision ID: 0100_github_sign_in
Revises: 0099_user_last_client
Create Date: 2026-12-29

Turns the catalogue's GitHub entry from a personal access token into a
reviewed connector (``engine.agents.connector_profiles``) behind the platform's
own **GitHub App** (``MCP_OAUTH_CLIENTS``, key ``github``).

A GitHub App rather than an OAuth App: a token reaches only the repositories
the user picked on GitHub and only what the app may do there, while an OAuth
App's ``repo`` scope is full control of every one. Its permissions are fixed on
the app, not asked for per sign-in, so the profile names no scopes: "Read only"
is ours to keep, by the lists below, and changes without a new sign-in.

**The rules.** Names and what each tool does were read from GitHub's server on
2026-12-29; the descriptions are ours. Guarded (asks in every mode): merging,
deleting a file, and a review, which can approve a pull request. Never offered:
creating and forking repositories (it needs the app to administer them), the
secret scan (it takes file contents to scan; the app has no right to it), and
``ui_get``, which only feeds GitHub's own widgets.

A user's GitHub server that ran on a key asks for the sign-in; the saved key
is deleted when that completes, not here.

Downgrade puts the entry and the users' servers back on a key.
"""
from __future__ import annotations

import json
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0100_github_sign_in"
down_revision: str | None = "0099_user_last_client"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

#: name -> (description, rule); the rule is read, write, guarded or blocked.
TOOLS: dict[str, tuple[str, str]] = {
    "search_repositories": ("Search repositories.", "read"),
    "search_code": ("Search code.", "read"),
    "search_issues": ("Search issues.", "read"),
    "search_pull_requests": ("Search pull requests.", "read"),
    "search_commits": ("Search commits.", "read"),
    "search_users": ("Search people.", "read"),
    "get_file_contents": ("Read a file or folder.", "read"),
    "issue_read": ("Read an issue and its comments.", "read"),
    "pull_request_read": ("Read a pull request, its changes and reviews.", "read"),
    "list_issues": ("List a repository's issues.", "read"),
    "list_pull_requests": ("List a repository's pull requests.", "read"),
    "list_commits": ("List a branch's commits.", "read"),
    "get_commit": ("Read a commit.", "read"),
    "list_branches": ("List branches.", "read"),
    "list_tags": ("List tags.", "read"),
    "get_tag": ("Read a tag.", "read"),
    "list_releases": ("List releases.", "read"),
    "get_latest_release": ("Read the latest release.", "read"),
    "get_release_by_tag": ("Read one release.", "read"),
    "get_label": ("Read a label.", "read"),
    "list_issue_types": ("List issue types.", "read"),
    "list_issue_fields": ("List issue fields.", "read"),
    "list_repository_collaborators": ("See who works on a repository.", "read"),
    "get_me": ("See your GitHub profile.", "read"),
    "get_teams": ("List your teams.", "read"),
    "get_team_members": ("List a team's members.", "read"),
    "issue_write": ("Create or change an issue.", "write"),
    "sub_issue_write": ("Add or change a sub-issue.", "write"),
    "update_issue_status": ("Change an issue's status.", "write"),
    "add_issue_comment": ("Comment on an issue or pull request.", "write"),
    "update_issue_comment": ("Change a comment.", "write"),
    "create_branch": ("Create a branch.", "write"),
    "create_or_update_file": ("Create or change a file.", "write"),
    "push_files": ("Push several files in one commit.", "write"),
    "create_pull_request": ("Open a pull request.", "write"),
    "update_pull_request": ("Change a pull request.", "write"),
    "update_pull_request_branch": ("Bring a pull request's branch up to date.", "write"),
    "add_reply_to_pull_request_comment": ("Reply to a review comment.", "write"),
    "add_comment_to_pending_review": ("Add a comment to your pending review.", "write"),
    "request_copilot_review": ("Ask Copilot for a review.", "write"),
    "merge_pull_request": ("Merge a pull request.", "guarded"),
    "delete_file": ("Delete a file.", "guarded"),
    "pull_request_review_write": ("Write, submit or delete a review.", "guarded"),
    "create_repository": ("Create a repository.", "blocked"),
    "fork_repository": ("Fork a repository.", "blocked"),
    "run_secret_scanning": ("Scan text for secrets.", "blocked"),
    "ui_get": ("Feed GitHub's own widgets.", "blocked"),
}

DESCRIPTION = "Read your code, issues and pull requests, and change them when you approve it."

PROFILE: dict = {
    "client": "github",
    # GitHub Apps take no scopes: the app's own permissions and the repositories picked decide.
    "scopes": {},
    "tools": {rule: [name for name, (_, given) in TOOLS.items() if given == rule]
              for rule in ("read", "guarded", "blocked")},
    "authorize": {"prompt": "select_account"},
    "auth_method": "client_secret_post",
    # GitHub's token answer does not say who signed in.
    "account": "login",
    "account_url": "https://api.github.com/user",
    # Not RFC 7009: GitHub deletes the user's whole grant to the app.
    "revoke_url": "https://api.github.com/applications/{client_id}/grant",
    "revoke_method": "delete_grant",
    "repositories_url": "https://github.com/apps/{app}/installations/new",
}

PREVIEW: list[dict] = [
    {"name": name, "description": description, "read_only": rule == "read", "destructive": rule != "read"}
    for name, (description, rule) in TOOLS.items() if rule != "blocked"
]


def upgrade() -> None:
    """Make the entry a reviewed connector and ask its users to sign in."""
    op.execute(sa.text(
        "UPDATE mcp_catalogue_entries SET auth_type = 'oauth', key_url = NULL, description = :description, "
        "oauth = CAST(:oauth AS JSONB), connector = CAST(:connector AS JSONB), "
        "tools_preview = CAST(:preview AS JSONB) WHERE id = 'github'"
    ).bindparams(description=DESCRIPTION, oauth=json.dumps({"registration": ["preregistered"]}),
                 connector=json.dumps(PROFILE), preview=json.dumps(PREVIEW)))
    op.execute(
        "UPDATE user_mcp_servers SET auth_type = 'oauth', health = 'auth_required' "
        "WHERE catalogue_id = 'github' AND auth_type = 'token'"
    )


def downgrade() -> None:
    """Back to the user's own key."""
    op.execute(sa.text(
        "UPDATE mcp_catalogue_entries SET auth_type = 'token', connector = NULL, tools_preview = NULL, "
        "key_url = 'https://github.com/settings/personal-access-tokens', description = :description, "
        "oauth = CAST(:oauth AS JSONB) WHERE id = 'github'"
    ).bindparams(
        description="Repositories, issues, pull requests and code search on GitHub, with your personal access token.",
        oauth=json.dumps({"scopes": [], "registration": ["preregistered"]})))
    op.execute(
        "UPDATE user_mcp_servers SET auth_type = 'token', oauth = NULL, health = 'auth_required' "
        "WHERE catalogue_id = 'github' AND auth_type = 'oauth'"
    )
