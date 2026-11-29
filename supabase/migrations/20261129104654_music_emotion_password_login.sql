CREATE TABLE music_emotion.password_credentials (
    user_id uuid PRIMARY KEY REFERENCES music_emotion.memberships (user_id) ON DELETE CASCADE,
    password_digest text NOT NULL UNIQUE CHECK (password_digest ~ '^[0-9a-f]{64}$')
);

CREATE TABLE music_emotion.login_attempts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    source_digest text NOT NULL CHECK (source_digest ~ '^[0-9a-f]{64}$'),
    reserved_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE music_emotion.password_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE music_emotion.login_attempts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON music_emotion.password_credentials, music_emotion.login_attempts
    FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.music_emotion_reserve_login(p_source_digest text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    attempts_from_source bigint;
    total_attempts bigint;
    reservation uuid;
BEGIN
    IF p_source_digest IS NULL OR p_source_digest !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'Invalid login source.' USING ERRCODE = '22023';
    END IF;

    -- Serialize reservations so concurrent requests cannot overspend either budget.
    PERFORM pg_advisory_xact_lock(735270, 112926);
    DELETE FROM music_emotion.login_attempts
    WHERE reserved_at <= clock_timestamp() - interval '5 minutes';

    SELECT count(*), count(*) FILTER (WHERE source_digest = p_source_digest)
    INTO total_attempts, attempts_from_source
    FROM music_emotion.login_attempts;

    -- At high load, preserve a reserve for sources with few recent failures.
    IF attempts_from_source >= 20
        OR total_attempts >= 320
        OR (total_attempts >= 200 AND attempts_from_source >= 2) THEN
        RETURN jsonb_build_object('retry_after', 60);
    END IF;

    INSERT INTO music_emotion.login_attempts (source_digest)
    VALUES (p_source_digest)
    RETURNING id INTO reservation;

    RETURN jsonb_build_object('id', reservation);
END;
$function$;

CREATE FUNCTION public.music_emotion_password_identity(p_password_digest text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT jsonb_build_object('user_id', identity.id, 'email', identity.email)
    FROM music_emotion.password_credentials AS credential
    JOIN auth.users AS identity ON identity.id = credential.user_id
    WHERE credential.password_digest = p_password_digest
        AND identity.email IS NOT NULL
        AND identity.email_confirmed_at IS NOT NULL;
$function$;

CREATE FUNCTION public.music_emotion_release_login(p_reservation_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $function$
    DELETE FROM music_emotion.login_attempts WHERE id = p_reservation_id;
$function$;

REVOKE ALL ON FUNCTION public.music_emotion_reserve_login(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.music_emotion_password_identity(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.music_emotion_release_login(uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.music_emotion_reserve_login(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.music_emotion_password_identity(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.music_emotion_release_login(uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
