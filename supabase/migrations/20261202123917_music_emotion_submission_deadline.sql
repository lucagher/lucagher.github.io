CREATE FUNCTION music_emotion.submission_deadline()
RETURNS timestamptz
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
    SELECT TIMESTAMPTZ '2027-01-20 23:00:00 Europe/Rome';
$function$;

REVOKE ALL ON FUNCTION music_emotion.submission_deadline() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.music_emotion_status(p_user_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT jsonb_build_object(
        'role', membership.role,
        'team', CASE WHEN team.id IS NOT NULL THEN
            jsonb_build_object('id', team.id, 'name', team.name, 'emoji', team.emoji)
        END,
        'submission_deadline', music_emotion.submission_deadline(),
        'submission_deadline_passed', statement_timestamp() >= music_emotion.submission_deadline(),
        'submission_enabled', EXISTS (SELECT 1 FROM music_emotion.test_labels)
            AND (membership.role = 'admin' OR statement_timestamp() < music_emotion.submission_deadline()),
        'leaderboard', (
            SELECT coalesce(
                jsonb_agg(
                    jsonb_build_object(
                        'team_name', ranked.name,
                        'emoji', ranked.emoji,
                        'score', ranked.score,
                        'submission_count', ranked.submission_count,
                        'last_submitted_at', ranked.last_submitted_at
                    ) ORDER BY ranked.score ASC NULLS LAST, lower(ranked.name), ranked.name
                ),
                '[]'::jsonb
            )
            FROM (
                SELECT listed_team.name, listed_team.emoji,
                    min(submission.score) AS score,
                    count(submission.id) AS submission_count,
                    max(submission.submitted_at) AS last_submitted_at
                FROM music_emotion.teams AS listed_team
                LEFT JOIN music_emotion.submissions AS submission ON submission.team_id = listed_team.id
                WHERE listed_team.listed_on_leaderboard
                GROUP BY listed_team.id
            ) AS ranked
        )
    ) || CASE
        WHEN membership.role = 'admin' THEN jsonb_build_object('teams', (
            SELECT coalesce(
                jsonb_agg(
                    jsonb_build_object(
                        'id', listed.id,
                        'name', listed.name,
                        'emoji', listed.emoji,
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

CREATE OR REPLACE FUNCTION public.music_emotion_submit(p_user_id uuid, p_predictions jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    submitting_team uuid;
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

    IF statement_timestamp() >= music_emotion.submission_deadline() THEN
        RAISE EXCEPTION 'The submission deadline has passed.' USING ERRCODE = '55000';
    END IF;

    SELECT result.score, result.canonical_predictions
    INTO STRICT final_score, canonical_predictions
    FROM music_emotion.score_predictions(p_predictions) AS result;

    INSERT INTO music_emotion.submissions (team_id, submitted_by, score, predictions, prediction_hash)
    VALUES (
        submitting_team, p_user_id, final_score, canonical_predictions,
        sha256(convert_to(canonical_predictions::text, 'UTF8'))
    )
    ON CONFLICT (team_id, prediction_hash) DO NOTHING;

    RETURN jsonb_build_object('score', final_score);
END;
$function$;

NOTIFY pgrst, 'reload schema';
