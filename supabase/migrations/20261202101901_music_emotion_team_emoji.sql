ALTER TABLE music_emotion.teams
ADD COLUMN emoji text CHECK (emoji IS NULL OR (emoji = btrim(emoji) AND octet_length(emoji) BETWEEN 1 AND 64));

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
        'submission_enabled', EXISTS (SELECT 1 FROM music_emotion.test_labels),
        'leaderboard', (
            SELECT coalesce(
                jsonb_agg(jsonb_build_object('team_name', scored.name, 'emoji', scored.emoji, 'score', scored.score)
                          ORDER BY scored.score, lower(scored.name), scored.name),
                '[]'::jsonb
            )
            FROM (
                SELECT ranked_team.name, ranked_team.emoji, min(submission.score) AS score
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

CREATE FUNCTION public.music_emotion_set_team_emoji(p_user_id uuid, p_team_id uuid, p_emoji text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    member_role text;
    member_team_id uuid;
    target_team_id uuid;
    changed_team music_emotion.teams%ROWTYPE;
BEGIN
    SELECT role, team_id INTO member_role, member_team_id
    FROM music_emotion.memberships
    WHERE user_id = p_user_id
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Challenge membership required.' USING ERRCODE = '42501';
    END IF;

    IF member_role = 'admin' THEN
        target_team_id := p_team_id;
    ELSIF p_team_id IS NULL OR p_team_id = member_team_id THEN
        target_team_id := member_team_id;
    ELSE
        RAISE EXCEPTION 'You can only change your own team emoji.' USING ERRCODE = '42501';
    END IF;

    IF target_team_id IS NULL OR (
        p_emoji IS NOT NULL AND (p_emoji <> btrim(p_emoji) OR octet_length(p_emoji) NOT BETWEEN 1 AND 64)
    ) THEN
        RAISE EXCEPTION 'Choose a team and supply a valid emoji.' USING ERRCODE = '22023';
    END IF;

    UPDATE music_emotion.teams
    SET emoji = p_emoji
    WHERE id = target_team_id
    RETURNING * INTO changed_team;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Team not found.' USING ERRCODE = 'P0002';
    END IF;

    RETURN jsonb_build_object('id', changed_team.id, 'name', changed_team.name, 'emoji', changed_team.emoji);
END;
$function$;

REVOKE ALL ON FUNCTION public.music_emotion_set_team_emoji(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.music_emotion_set_team_emoji(uuid, uuid, text) TO service_role;

NOTIFY pgrst, 'reload schema';
