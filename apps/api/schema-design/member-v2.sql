-- Candidate for product schema v2. NOT run by PostgresStore.initialize.
-- Apply once in an isolated database for review. No production state is rewritten.
BEGIN;
CREATE TABLE member_account (
  user_id text PRIMARY KEY CHECK (length(user_id) BETWEEN 1 AND 128),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE member_wechat_identity (
  app_id text NOT NULL CHECK (length(btrim(app_id)) BETWEEN 1 AND 128),
  -- Same app-scoped identity HMAC as MiniProgramSessions, never the raw openid.
  subject_hash text NOT NULL CHECK (subject_hash ~ '^[0-9a-f]{64}$'),
  user_id text NOT NULL REFERENCES member_account ON DELETE CASCADE,
  bound_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, subject_hash),
  UNIQUE (user_id, app_id)
);

CREATE TABLE member_profile (
  user_id text PRIMARY KEY REFERENCES member_account ON DELETE CASCADE,
  nickname text NOT NULL DEFAULT '棋友' CHECK (length(btrim(nickname)) BETWEEN 1 AND 32 AND nickname = btrim(nickname)),
  avatar_key text CHECK (avatar_key ~ '^[a-zA-Z0-9/_-]{1,120}$'),
  bio text NOT NULL DEFAULT '' CHECK (length(bio) <= 160),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE member_login_day (
  user_id text NOT NULL REFERENCES member_account ON DELETE CASCADE,
  login_day date NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Shanghai')::date),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, login_day),
  CHECK (login_day = (first_seen_at AT TIME ZONE 'Asia/Shanghai')::date)
);

-- Resolve or create a member after (and only after) a verified WeChat code exchange.
-- An explicit bind supplies an EXISTING authenticated member as bind_to; it never merges accounts.
CREATE FUNCTION member_wechat_login(app text, subject text, bind_to text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE owner_id text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('member/wechat/' || app || '/' || subject, 0));
  SELECT user_id INTO owner_id FROM member_wechat_identity
    WHERE app_id = app AND subject_hash = subject;
  IF owner_id IS NOT NULL AND bind_to IS NOT NULL AND owner_id <> bind_to THEN
    RAISE EXCEPTION 'WeChat identity already bound' USING ERRCODE = '23505';
  END IF;
  IF owner_id IS NULL THEN
    owner_id := coalesce(bind_to, 'wx_' || subject);
    IF bind_to IS NULL THEN
      INSERT INTO member_account(user_id) VALUES(owner_id) ON CONFLICT DO NOTHING;
    END IF;
    INSERT INTO member_wechat_identity(app_id, subject_hash, user_id) VALUES(app, subject, owner_id);
  END IF;
  INSERT INTO member_profile(user_id) VALUES(owner_id) ON CONFLICT DO NOTHING;
  INSERT INTO member_login_day(user_id) VALUES(owner_id) ON CONFLICT DO NOTHING;
  RETURN owner_id;
END $$;

-- Current streak remains valid until the end of the day after the latest login.
CREATE FUNCTION member_login_stats(member text, as_of date DEFAULT ((now() AT TIME ZONE 'Asia/Shanghai')::date))
RETURNS TABLE (current_days integer, longest_days integer, total_days integer)
LANGUAGE sql STABLE AS $$
  WITH days AS (
    SELECT login_day, login_day - (row_number() OVER (ORDER BY login_day))::int AS seq
    FROM member_login_day WHERE user_id = member AND login_day <= as_of
  ), runs AS (
    SELECT max(login_day) AS last_day, count(*)::int AS n FROM days GROUP BY seq
  )
  SELECT coalesce(max(n) FILTER (WHERE last_day >= as_of - 1), 0),
         coalesce(max(n), 0), coalesce(sum(n), 0)::int FROM runs
$$;

-- Keep stable catalog IDs (e.g. london-system) even if a publisher changes its URL.
CREATE TABLE discovery_video (
  video_id text PRIMARY KEY CHECK (video_id ~ '^[a-z0-9-]{1,100}$'),
  platform text NOT NULL,
  title text NOT NULL CHECK (length(btrim(title)) > 0),
  source_url text NOT NULL CHECK (source_url LIKE 'https://%'),
  archived boolean NOT NULL DEFAULT false,
  UNIQUE (platform, source_url)
);

-- One row per member and video. These are observations, not playback telemetry.
CREATE TABLE member_video_history (
  user_id text NOT NULL REFERENCES member_account ON DELETE CASCADE,
  video_id text NOT NULL REFERENCES discovery_video ON DELETE RESTRICT,
  first_opened_at timestamptz,
  last_opened_at timestamptz,
  marked_watched_at timestamptz,
  last_activity_at timestamptz GENERATED ALWAYS AS (greatest(last_opened_at, marked_watched_at)) STORED,
  PRIMARY KEY (user_id, video_id),
  CHECK ((first_opened_at IS NULL) = (last_opened_at IS NULL)),
  CHECK (last_opened_at >= first_opened_at),
  CHECK (last_opened_at IS NOT NULL OR marked_watched_at IS NOT NULL)
);
CREATE INDEX member_video_timeline ON member_video_history (user_id, last_activity_at DESC, video_id DESC);

-- member comes from the authenticated server-side principal; callers cannot submit a timestamp.
CREATE FUNCTION member_record_video(member text, video text, action text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE seen timestamptz := statement_timestamp();
BEGIN
  IF action IS NULL OR action NOT IN ('opened', 'marked_watched') THEN
    RAISE EXCEPTION 'Unsupported video activity' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM discovery_video WHERE video_id = video AND NOT archived FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Video unavailable' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO member_video_history AS h
    (user_id, video_id, first_opened_at, last_opened_at, marked_watched_at)
    VALUES (member, video, CASE WHEN action='opened' THEN seen END,
      CASE WHEN action='opened' THEN seen END, CASE WHEN action='marked_watched' THEN seen END)
    ON CONFLICT (user_id, video_id) DO UPDATE SET
      first_opened_at = least(h.first_opened_at, EXCLUDED.first_opened_at),
      last_opened_at = greatest(h.last_opened_at, EXCLUDED.last_opened_at),
      marked_watched_at = least(h.marked_watched_at, EXCLUDED.marked_watched_at);
END $$;
COMMIT;
