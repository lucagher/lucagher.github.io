ALTER TABLE music_emotion.teams
ADD COLUMN listed_on_leaderboard boolean NOT NULL DEFAULT true;

-- Keep the empty verification team outside the participant standings.
UPDATE music_emotion.teams AS team
SET listed_on_leaderboard = false
WHERE lower(team.name) = 'prova'
  AND NOT EXISTS (SELECT 1 FROM music_emotion.memberships AS member WHERE member.team_id = team.id)
  AND NOT EXISTS (SELECT 1 FROM music_emotion.submissions AS submission WHERE submission.team_id = team.id);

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
                jsonb_agg(
                    jsonb_build_object(
                        'team_name', ranked.name,
                        'emoji', ranked.emoji,
                        'score', ranked.score,
                        'submission_count', ranked.submission_count
                    ) ORDER BY ranked.score ASC NULLS LAST, lower(ranked.name), ranked.name
                ),
                '[]'::jsonb
            )
            FROM (
                SELECT listed_team.name, listed_team.emoji,
                    min(submission.score) AS score, count(submission.id) AS submission_count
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

NOTIFY pgrst, 'reload schema';
