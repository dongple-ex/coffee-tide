BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE public.work_agent_devices (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  device_id uuid PRIMARY KEY,
  generation integer NOT NULL CHECK (generation > 0),
  status text NOT NULL CHECK (status IN ('pending', 'active', 'revoked')),
  public_key text NOT NULL CHECK (public_key ~ '^MCowBQYDK2VwAyEA[A-Za-z0-9_-]{43}$'),
  enrollment_hash text CHECK (enrollment_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (user_id, generation),
  UNIQUE (user_id, device_id, generation),
  CHECK ((status = 'pending') = (enrollment_hash IS NOT NULL)),
  CHECK ((status = 'pending') = (expires_at IS NOT NULL))
);
CREATE UNIQUE INDEX work_devices_current ON public.work_agent_devices (user_id, status)
  WHERE status IN ('active', 'pending');

CREATE TABLE public.work_device_challenges (
  device_id uuid NOT NULL REFERENCES public.work_agent_devices(device_id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('challenge', 'nonce')),
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (device_id, purpose, digest)
);
CREATE INDEX work_device_challenges_expiry ON public.work_device_challenges (device_id, expires_at);

ALTER TABLE public.work_agent_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_device_challenges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.work_agent_devices, public.work_device_challenges FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.work_agent_devices TO service_role;

CREATE FUNCTION public.work_device_identity(
  p_action text, p_user uuid, p_device uuid, p_generation integer, p_public_key text, p_digest text, p_until timestamptz
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $identity$
DECLARE
  v_generation integer;
  v_now timestamptz;
  v_previous uuid;
BEGIN
  IF p_user IS NULL OR p_device IS NULL THEN RETURN 0; END IF;
  IF p_action IN ('enroll', 'confirm', 'revoke') THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('work-device:' || p_user::text, 0));
  END IF;
  IF p_action = 'enroll' THEN
    SELECT coalesce(max(generation), 0) + 1 INTO v_generation FROM public.work_agent_devices WHERE user_id = p_user;
    UPDATE public.work_agent_devices SET status='revoked', enrollment_hash=NULL, expires_at=NULL
      WHERE user_id=p_user AND status='pending';
    INSERT INTO public.work_agent_devices (user_id,device_id,generation,status,public_key,enrollment_hash,expires_at)
      VALUES (p_user,p_device,v_generation,'pending',p_public_key,p_digest,clock_timestamp() + interval '5 minutes');
    RETURN v_generation;
  END IF;

  IF p_action = 'confirm' THEN
    PERFORM 1 FROM public.work_agent_devices
    WHERE user_id=p_user AND device_id=p_device AND generation=p_generation AND public_key=p_public_key
      AND status='pending' AND enrollment_hash=p_digest AND expires_at>clock_timestamp() FOR UPDATE;
    IF NOT FOUND THEN RETURN 0; END IF;
    UPDATE public.work_agent_devices SET status='revoked'
      WHERE user_id=p_user AND status='active' RETURNING device_id INTO v_previous;
    DELETE FROM public.work_device_challenges WHERE device_id=v_previous;
    UPDATE public.work_agent_devices SET status='active', enrollment_hash=NULL, expires_at=NULL
      WHERE device_id=p_device AND expires_at>clock_timestamp();
    IF NOT FOUND THEN RAISE SQLSTATE 'P1020'; END IF;
    RETURN p_generation;
  END IF;

  IF p_action = 'revoke' THEN
    UPDATE public.work_agent_devices SET status='revoked', enrollment_hash=NULL, expires_at=NULL
      WHERE user_id=p_user AND device_id=p_device AND generation=p_generation AND status IN ('pending', 'active');
    IF NOT FOUND THEN RETURN 0; END IF;
    DELETE FROM public.work_device_challenges WHERE device_id=p_device;
    RETURN p_generation;
  END IF;

  PERFORM 1 FROM public.work_agent_devices
    WHERE user_id=p_user AND device_id=p_device AND generation=p_generation AND status='active'
      AND public_key=p_public_key FOR UPDATE;
  IF NOT FOUND OR p_digest IS NULL THEN RETURN 0; END IF;
  v_now := clock_timestamp();
  DELETE FROM public.work_device_challenges WHERE device_id=p_device AND expires_at<=v_now;
  IF p_action='session' THEN
    DELETE FROM public.work_device_challenges
      WHERE device_id=p_device AND purpose='challenge' AND digest=p_digest AND expires_at>v_now;
    IF NOT FOUND THEN RETURN 0; END IF;
  ELSIF p_action='challenge' THEN
    IF (SELECT count(*) FROM public.work_device_challenges WHERE device_id=p_device AND purpose='challenge') >= 8
      THEN RETURN 0; END IF;
    INSERT INTO public.work_device_challenges VALUES (p_device,'challenge',p_digest,v_now + interval '60 seconds');
  ELSIF p_action='nonce' THEN
    IF p_until IS NULL OR p_until<=v_now OR p_until>v_now + interval '120 seconds' THEN RETURN 0; END IF;
    INSERT INTO public.work_device_challenges VALUES (p_device,'nonce',p_digest,p_until) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN 0; END IF;
  ELSE
    RETURN 0;
  END IF;
  RETURN p_generation;
EXCEPTION WHEN SQLSTATE 'P1020' THEN RETURN 0;
END;
$identity$;

REVOKE ALL ON FUNCTION public.work_device_identity(text,uuid,uuid,integer,text,text,timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.work_device_identity(text,uuid,uuid,integer,text,text,timestamptz) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
