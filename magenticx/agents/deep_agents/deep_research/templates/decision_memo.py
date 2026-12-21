"""The Decision memo report format."""

DECISION_MEMO = """## Report format: Decision memo
Write the report as a memo that supports one decision:
1. `# <title>` then **Recommendation**: the option you recommend and the one-line reason.
2. `## Context`: the decision and its constraints, as the user described them.
3. `## Options`: a `###` section per option, its evidence for and against, with citations.
4. `## Risks`: what could make the recommendation wrong, and what would change it.
5. `## Open questions`: what the decision-maker should still check.
Separate what the sources establish from your own judgement; label the judgement as such."""
