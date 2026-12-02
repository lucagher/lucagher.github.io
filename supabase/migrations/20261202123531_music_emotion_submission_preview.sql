CREATE FUNCTION music_emotion.score_predictions(p_predictions jsonb)
RETURNS TABLE (score double precision, canonical_predictions jsonb)
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
    expected_rows bigint;
    supplied_rows bigint;
    matching_rows bigint;
BEGIN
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
    INTO expected_rows, supplied_rows, matching_rows, score, canonical_predictions;

    IF expected_rows = 0 THEN
        RAISE EXCEPTION 'Submissions are not open yet.' USING ERRCODE = '55000';
    END IF;

    IF expected_rows <> supplied_rows OR expected_rows <> matching_rows THEN
        RAISE EXCEPTION 'Use each row_id from the submission template exactly once.' USING ERRCODE = '22023';
    END IF;

    score := least(score, sqrt(8::double precision));
    RETURN NEXT;
END;
$function$;

REVOKE ALL ON FUNCTION music_emotion.score_predictions(jsonb) FROM PUBLIC, anon, authenticated, service_role;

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

CREATE FUNCTION public.music_emotion_preview_submission(p_user_id uuid, p_predictions jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    final_score double precision;
BEGIN
    PERFORM 1 FROM music_emotion.memberships
    WHERE user_id = p_user_id AND role = 'admin'
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Administrator access required.' USING ERRCODE = '42501';
    END IF;

    SELECT result.score INTO STRICT final_score
    FROM music_emotion.score_predictions(p_predictions) AS result;

    RETURN jsonb_build_object('score', final_score);
END;
$function$;

REVOKE ALL ON FUNCTION public.music_emotion_preview_submission(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.music_emotion_preview_submission(uuid, jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';
