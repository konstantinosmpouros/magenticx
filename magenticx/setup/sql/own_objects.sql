-- Give every object in this database's `public` schema to the role named by
-- the session setting `setup.owner` (set by db_roles.sql before \ir).
--
-- Extension members (pgvector's types and functions) stay with the extension's
-- owner: they are the extension's, and the service only needs to use them.
-- Moving a table also moves its indexes and the sequences its columns own.
DO $own$
DECLARE
    target name := current_setting('setup.owner');
    target_oid oid := target::regrole::oid;
    obj record;
BEGIN
    -- Tables, partitioned tables, views, materialized views, foreign tables.
    FOR obj IN
        SELECT c.oid::regclass AS ident, c.relkind
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
          AND c.relowner <> target_oid
          AND NOT EXISTS (SELECT 1 FROM pg_depend d
                          WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
    LOOP
        EXECUTE format('ALTER %s %s OWNER TO %I',
                       CASE obj.relkind WHEN 'v' THEN 'VIEW'
                                        WHEN 'm' THEN 'MATERIALIZED VIEW'
                                        WHEN 'f' THEN 'FOREIGN TABLE'
                                        ELSE 'TABLE' END,
                       obj.ident, target);
    END LOOP;

    -- Free-standing sequences (column-owned ones moved with their table above).
    FOR obj IN
        SELECT c.oid::regclass AS ident
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'S' AND c.relowner <> target_oid
          AND NOT EXISTS (SELECT 1 FROM pg_depend d
                          WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
    LOOP
        EXECUTE format('ALTER SEQUENCE %s OWNER TO %I', obj.ident, target);
    END LOOP;

    -- Enums, domains, ranges and stand-alone composite types (array types follow
    -- their element; a table's row type follows the table).
    FOR obj IN
        SELECT t.oid::regtype AS ident
        FROM pg_type t
        JOIN pg_namespace n ON n.oid = t.typnamespace
        LEFT JOIN pg_class c ON c.oid = t.typrelid
        WHERE n.nspname = 'public'
          AND t.typowner <> target_oid
          AND (t.typtype IN ('e', 'd', 'r') OR (t.typtype = 'c' AND c.relkind = 'c'))
          AND NOT EXISTS (SELECT 1 FROM pg_depend d
                          WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e')
    LOOP
        EXECUTE format('ALTER TYPE %s OWNER TO %I', obj.ident, target);
    END LOOP;

    -- Functions and procedures (e.g. trigger functions a migration created).
    FOR obj IN
        SELECT p.oid::regprocedure AS ident, p.prokind
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proowner <> target_oid
          AND p.prokind IN ('f', 'p', 'a')
          AND NOT EXISTS (SELECT 1 FROM pg_depend d
                          WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
    LOOP
        EXECUTE format('ALTER %s %s OWNER TO %I',
                       CASE obj.prokind WHEN 'a' THEN 'AGGREGATE' ELSE 'ROUTINE' END,
                       obj.ident, target);
    END LOOP;
END
$own$;
