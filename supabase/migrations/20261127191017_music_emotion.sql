CREATE SCHEMA music_emotion;
REVOKE ALL ON SCHEMA music_emotion FROM PUBLIC, anon, authenticated;

CREATE TABLE music_emotion.teams (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 80)
);

CREATE UNIQUE INDEX music_emotion_team_names ON music_emotion.teams (lower(name));

CREATE TABLE music_emotion.memberships (
    user_id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
    role text NOT NULL,
    team_id uuid REFERENCES music_emotion.teams (id),
    CHECK ((role = 'admin' AND team_id IS NULL) OR (role = 'participant' AND team_id IS NOT NULL))
);

CREATE TABLE music_emotion.test_labels (
    row_id text PRIMARY KEY,
    track_id text NOT NULL,
    valence double precision NOT NULL CHECK (valence BETWEEN -1 AND 1),
    arousal double precision NOT NULL CHECK (arousal BETWEEN -1 AND 1)
);

CREATE TABLE music_emotion.submissions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id uuid NOT NULL REFERENCES music_emotion.teams (id),
    submitted_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
    submitted_at timestamptz NOT NULL DEFAULT now(),
    score double precision NOT NULL CHECK (score BETWEEN 0 AND sqrt(8::double precision)),
    predictions jsonb NOT NULL,
    prediction_hash bytea NOT NULL,
    UNIQUE (team_id, prediction_hash)
);

ALTER TABLE music_emotion.teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE music_emotion.memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE music_emotion.test_labels ENABLE ROW LEVEL SECURITY;
ALTER TABLE music_emotion.submissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA music_emotion FROM PUBLIC, anon, authenticated;

INSERT INTO storage.buckets (id, name, public)
VALUES ('music-emotion-data', 'music-emotion-data', false);

CREATE POLICY music_emotion_private_objects ON storage.objects AS RESTRICTIVE
    FOR ALL TO anon, authenticated
    USING (bucket_id <> 'music-emotion-data')
    WITH CHECK (bucket_id <> 'music-emotion-data');

CREATE FUNCTION public.music_emotion_status(p_user_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT jsonb_build_object(
        'role', membership.role,
        'team', CASE WHEN team.id IS NOT NULL THEN jsonb_build_object('id', team.id, 'name', team.name) END,
        'submission_enabled', EXISTS (SELECT 1 FROM music_emotion.test_labels),
        'leaderboard', (
            SELECT coalesce(
                jsonb_agg(jsonb_build_object('team_name', scored.name, 'score', scored.score)
                          ORDER BY scored.score, lower(scored.name), scored.name),
                '[]'::jsonb
            )
            FROM (
                SELECT ranked_team.name, min(submission.score) AS score
                FROM music_emotion.teams AS ranked_team
                JOIN music_emotion.submissions AS submission ON submission.team_id = ranked_team.id
                GROUP BY ranked_team.id
            ) AS scored
        )
    ) || CASE
        WHEN membership.role = 'admin' THEN jsonb_build_object('teams', (
            SELECT coalesce(
                jsonb_agg(
                    jsonb_build_object(
                        'id', listed.id,
                        'name', listed.name,
                        'member_count', (SELECT count(*) FROM music_emotion.memberships WHERE team_id = listed.id),
                        'submission_count', (SELECT count(*) FROM music_emotion.submissions WHERE team_id = listed.id)
                    ) ORDER BY lower(listed.name), listed.name
                ),
                '[]'::jsonb
            )
            FROM music_emotion.teams AS listed
        ))
        ELSE '{}'::jsonb
    END
    FROM music_emotion.memberships AS membership
    LEFT JOIN music_emotion.teams AS team ON team.id = membership.team_id
    WHERE membership.user_id = p_user_id;
$function$;

CREATE FUNCTION public.music_emotion_create_team(p_user_id uuid, p_name text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    created_team music_emotion.teams%ROWTYPE;
BEGIN
    PERFORM 1 FROM music_emotion.memberships
    WHERE user_id = p_user_id AND role = 'admin'
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Administrator access required.' USING ERRCODE = '42501';
    END IF;

    IF p_name IS NULL OR char_length(btrim(p_name)) NOT BETWEEN 1 AND 80 THEN
        RAISE EXCEPTION 'Enter a team name with 1 to 80 characters.' USING ERRCODE = '22023';
    END IF;

    INSERT INTO music_emotion.teams (name)
    VALUES (btrim(p_name))
    RETURNING * INTO created_team;

    RETURN jsonb_build_object('id', created_team.id, 'name', created_team.name);
END;
$function$;

CREATE FUNCTION public.music_emotion_submit(p_user_id uuid, p_predictions jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    submitting_team uuid;
    expected_rows bigint;
    supplied_rows bigint;
    matching_rows bigint;
    final_score double precision;
    canonical_predictions jsonb;
BEGIN
    SELECT team_id INTO submitting_team
    FROM music_emotion.memberships
    WHERE user_id = p_user_id AND role = 'participant'
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'A participant team is required.' USING ERRCODE = '42501';
    END IF;

    IF jsonb_typeof(p_predictions) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'Invalid prediction data.' USING ERRCODE = '22023';
    END IF;

    LOCK TABLE music_emotion.test_labels IN SHARE MODE;

    WITH submitted AS (
        SELECT * FROM jsonb_to_recordset(p_predictions)
            AS prediction(row_id text, valence_hat double precision, arousal_hat double precision)
    ), paired AS (
        SELECT label.row_id, label.track_id,
               submitted.valence_hat - label.valence AS valence_error,
               submitted.arousal_hat - label.arousal AS arousal_error
        FROM music_emotion.test_labels AS label
        JOIN submitted USING (row_id)
        WHERE submitted.valence_hat BETWEEN -1 AND 1 AND submitted.arousal_hat BETWEEN -1 AND 1
    ), per_track AS (
        SELECT avg(sqrt(valence_error * valence_error + arousal_error * arousal_error)) AS error
        FROM paired
        GROUP BY track_id
    )
    SELECT (SELECT count(*) FROM music_emotion.test_labels),
           (SELECT count(*) FROM submitted),
           (SELECT count(DISTINCT row_id) FROM paired),
           (SELECT avg(error) FROM per_track),
           (SELECT jsonb_agg(to_jsonb(submitted) ORDER BY row_id) FROM submitted)
    INTO expected_rows, supplied_rows, matching_rows, final_score, canonical_predictions;

    IF expected_rows = 0 THEN
        RAISE EXCEPTION 'Submissions are not open yet.' USING ERRCODE = '55000';
    END IF;

    IF expected_rows <> supplied_rows OR expected_rows <> matching_rows THEN
        RAISE EXCEPTION 'Use each row_id from the submission template exactly once.' USING ERRCODE = '22023';
    END IF;

    final_score := least(final_score, sqrt(8::double precision));

    INSERT INTO music_emotion.submissions (team_id, submitted_by, score, predictions, prediction_hash)
    VALUES (
        submitting_team, p_user_id, final_score, canonical_predictions,
        sha256(convert_to(canonical_predictions::text, 'UTF8'))
    )
    ON CONFLICT (team_id, prediction_hash) DO NOTHING;

    RETURN jsonb_build_object('score', final_score);
END;
$function$;

REVOKE ALL ON FUNCTION public.music_emotion_status(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.music_emotion_create_team(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.music_emotion_submit(uuid, jsonb) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.music_emotion_status(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.music_emotion_create_team(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.music_emotion_submit(uuid, jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';
