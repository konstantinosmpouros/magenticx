"""The schema of the skill tables, asserted on every boot.

``agent_runtime`` has no alembic chain; DDL-on-boot is the convention the
checkpointer established and agent memory follows (``SkillStore.setup`` runs
``DDL`` and then ``COMMENTS``). The trade is deliberate: no versioned history
for these tables, so every column the code reads is asserted here with an
``ADD COLUMN IF NOT EXISTS`` line as well as in its ``CREATE TABLE``.
"""

DDL = """
CREATE TABLE IF NOT EXISTS skill_pool (
    user_id     text NOT NULL,
    skill_name  text NOT NULL,
    type        text NOT NULL DEFAULT 'custom',
    category    text NOT NULL DEFAULT '',
    description text NOT NULL DEFAULT '',
    -- Provenance. Only knowable at write time and not backfillable, which is
    -- why it is in the first version of this table rather than added later:
    -- `create_skill` lets an agent author a skill, and "who wrote this" is a
    -- review signal for content the model will later follow as instructions.
    origin           text NOT NULL DEFAULT 'user',
    created_by_agent text,
    added_at    timestamptz NOT NULL DEFAULT now(),
    deleted_at  timestamptz,
    PRIMARY KEY (user_id, skill_name)
);

CREATE TABLE IF NOT EXISTS skill_files (
    user_id     text NOT NULL,
    skill_name  text NOT NULL,
    path        text NOT NULL,
    content     text NOT NULL,
    encoding    text NOT NULL DEFAULT 'utf-8',
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, skill_name, path)
);

CREATE TABLE IF NOT EXISTS agent_skills (
    user_id     text NOT NULL,
    agent_slug  text NOT NULL,
    skill_name  text NOT NULL,
    assigned_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, agent_slug, skill_name)
);

-- `agent_runtime` has no alembic chain, so `CREATE TABLE IF NOT EXISTS` is the
-- only schema step — and it does nothing once the table exists. A column added
-- after a deployment has already booted would therefore never appear. These
-- keep the DDL genuinely idempotent: every column the code reads is asserted
-- here, not just in the CREATE above. Add a matching line with every new column.
ALTER TABLE skill_pool  ADD COLUMN IF NOT EXISTS origin           text NOT NULL DEFAULT 'user';
ALTER TABLE skill_pool  ADD COLUMN IF NOT EXISTS created_by_agent text;
ALTER TABLE skill_pool  ADD COLUMN IF NOT EXISTS description      text NOT NULL DEFAULT '';
ALTER TABLE skill_pool  ADD COLUMN IF NOT EXISTS deleted_at       timestamptz;
ALTER TABLE skill_files ADD COLUMN IF NOT EXISTS encoding         text NOT NULL DEFAULT 'utf-8';

-- Plan 30: remote entries point at a shared copy. `source_ref` is that copy's
-- content hash; `source_commit` is the upstream commit (or artifact digest) it
-- was fetched at, kept for provenance; `licence` is what the user was shown.
ALTER TABLE skill_pool  ADD COLUMN IF NOT EXISTS source_id        text;
ALTER TABLE skill_pool  ADD COLUMN IF NOT EXISTS source_ref       text;
ALTER TABLE skill_pool  ADD COLUMN IF NOT EXISTS source_commit    text;
ALTER TABLE skill_pool  ADD COLUMN IF NOT EXISTS licence          text;

CREATE TABLE IF NOT EXISTS remote_skill_sources (
    source_id      text PRIMARY KEY,
    source_ref     text NOT NULL DEFAULT '',
    synced_at      timestamptz,
    last_error     text,
    skill_count    integer NOT NULL DEFAULT 0,
    admitted_count integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS skill_catalogue (
    source_id     text NOT NULL,
    skill_id      text NOT NULL,
    name          text NOT NULL,
    description   text NOT NULL DEFAULT '',
    category      text NOT NULL DEFAULT '',
    licence       text,
    risk          text,
    source_ref    text NOT NULL DEFAULT '',
    entry_path    text NOT NULL DEFAULT '',
    meta_sha      text NOT NULL DEFAULT '',
    content_ref   text NOT NULL DEFAULT '',
    artifact_url  text,
    artifact_type text,
    refusal       text,
    withdrawn_at  timestamptz,
    updated_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (source_id, skill_id)
);

CREATE TABLE IF NOT EXISTS remote_skill_manifest (
    source_id  text NOT NULL,
    skill_id   text NOT NULL,
    path       text NOT NULL,
    blob_sha   text NOT NULL,
    size       integer NOT NULL,
    PRIMARY KEY (source_id, skill_id, path)
);

CREATE TABLE IF NOT EXISTS remote_skill_files (
    source_id   text NOT NULL,
    skill_id    text NOT NULL,
    content_ref text NOT NULL,
    path        text NOT NULL,
    content     text NOT NULL,
    encoding    text NOT NULL DEFAULT 'utf-8',
    sha256      text NOT NULL,
    fetched_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (source_id, skill_id, content_ref, path)
);

-- Every column the search reads, asserted for a table created by an earlier
-- version of this DDL (same reason as the skill_pool lines above).
ALTER TABLE skill_catalogue ADD COLUMN IF NOT EXISTS refusal       text;
ALTER TABLE skill_catalogue ADD COLUMN IF NOT EXISTS content_ref   text NOT NULL DEFAULT '';
ALTER TABLE skill_catalogue ADD COLUMN IF NOT EXISTS artifact_type text;

-- The search vector: name and folder id weigh most, then category, then the
-- description. One configuration ('english') throughout, because a query is
-- parsed with one configuration and a mismatch silently matches nothing.
ALTER TABLE skill_catalogue ADD COLUMN IF NOT EXISTS search tsvector
    GENERATED ALWAYS AS (
        setweight(to_tsvector('english', coalesce(name, '') || ' ' || replace(skill_id, '-', ' ')), 'A') ||
        setweight(to_tsvector('english', coalesce(category, '')), 'B') ||
        setweight(to_tsvector('english', coalesce(description, '')), 'C')
    ) STORED;
CREATE INDEX IF NOT EXISTS skill_catalogue_search_idx ON skill_catalogue USING gin (search);
CREATE INDEX IF NOT EXISTS skill_catalogue_skill_id_idx ON skill_catalogue (skill_id);
"""

COMMENTS = [
    "COMMENT ON TABLE skill_pool IS "
    "'One row per skill a user holds. type=global rows are references into the "
    "volume catalogue and carry no skill_files rows.'",
    "COMMENT ON TABLE skill_files IS "
    "'Content of user-authored (custom) skills. path is relative to the skill "
    "folder, e.g. SKILL.md or templates/plan.md.'",
    "COMMENT ON TABLE agent_skills IS "
    "'Tier 2: which pool skills the user switched on for which agent.'",
    "COMMENT ON TABLE skill_catalogue IS "
    "'Searchable index of platform + remote skills. refusal IS NOT NULL rows were "
    "seen but failed a gate; they are kept so the sync can skip re-reading them.'",
    "COMMENT ON TABLE remote_skill_manifest IS "
    "'File list of each remote skill at the catalogue commit: path, git blob sha, "
    "size. No content - it is what lets an Add verify every file.'",
    "COMMENT ON TABLE remote_skill_files IS "
    "'Shared, immutable copies of remote skills someone added or previewed, "
    "keyed by content hash.'",
    "COMMENT ON TABLE remote_skill_sources IS "
    "'One row per allowlisted source: last synced ref and outcome.'",
]
