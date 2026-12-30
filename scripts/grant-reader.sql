-- Lets dashboard_reader read every column in schema public except credentials.
-- Run in one app database as a superuser; safe to run again:
--   psql -X -v ON_ERROR_STOP=1 --single-transaction -d <database> -f scripts/grant-reader.sql
--
-- Tables and columns added later stay unreadable until this runs again, because
-- they may hold credentials too. The rule matches is_credential_column in
-- Seer's scripts/applications.py; keep the two in step.

-- "passwordHash" reads as "password_hash".
CREATE FUNCTION pg_temp.words(name text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT btrim(regexp_replace(lower(regexp_replace(name, '([a-z0-9])([A-Z])', '\1_\2', 'g')),
                              '[^a-z0-9]+', '_', 'g'), '_')
$$;

-- Whether a column holds something that signs a person in, or helps to:
-- passwords and tokens (hashed or not), one-time codes, passkey material, OAuth
-- account ids, push subscription keys, login session ids. Reads names and types
-- only. category is pg_type.typcategory.
CREATE FUNCTION pg_temp.is_credential(tbl text, col text, category text, has_expiry boolean)
RETURNS boolean LANGUAGE sql AS $$
  SELECT CASE
    -- Yes/no values, dates and enum labels are never credentials, nor are
    -- columns that only describe one (token_type, token_version).
    WHEN category IN ('B', 'D', 'T', 'E') THEN false
    WHEN c ~ '_(type|kind|status|name|version|count)$' THEN false
    -- One-time codes, which may be stored as numbers.
    WHEN c ~ '(^|_)(otp|totp|pin|passcode|(recovery|backup|reset|activation|verification|login)_codes?)(_|$)' THEN true
    WHEN category = 'N' THEN false
    WHEN c ~ ('(^|_)('
      'password[a-z]*|passwd|pwd|passphrase|passcode|(pass|pw)_hash'
      '|secrets?|tokens?|credentials?|jwt|salt|p256dh'
      '|api_?keys?|(public|private|access|signing|encryption|session)_keys?'
      '|(google|apple|facebook|github|microsoft|oauth|oidc)_(sub|id|user_id)'
      ')(_|$)') THEN true
    -- A sessions table that expires holds logins: its key is the cookie.
    WHEN t ~ '(^|_)sessions?$' AND has_expiry
      THEN c IN ('id', 'sid', 'session_id', 'sess', 'data', 'session_data')
    WHEN t ~ '(^|_)push_subscriptions?$' THEN c IN ('endpoint', 'auth', 'keys', 'subscription')
    WHEN t ~ '(^|_)(passkey|webauthn|auth|login)_challenges?$' THEN c = 'challenge'
    ELSE false
  END
  FROM (SELECT pg_temp.words(tbl) AS t, pg_temp.words(col) AS c) names
$$;

CREATE TEMP TABLE reader_columns ON COMMIT DROP AS
SELECT c.oid AS relation, c.relname AS table_name, a.attnum, a.attname AS column_name,
       pg_temp.is_credential(c.relname, a.attname, t.typcategory::text,
         bool_or(pg_temp.words(a.attname) IN
           ('expires_at', 'expires', 'expire', 'expiry', 'expire_date')) OVER (PARTITION BY c.oid)
       ) AS withheld
FROM pg_class c
JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
JOIN pg_type t ON t.oid = a.atttypid
WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f');

DO $$
DECLARE
  item record;
  exposed text;
BEGIN
  -- Stop new tables from being readable as they are created.
  FOR item IN
    SELECT DISTINCT d.defaclrole::regrole AS owner, d.defaclnamespace AS namespace
    FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
    WHERE d.defaclobjtype = 'r' AND a.grantee = 'dashboard_reader'::regrole
  LOOP
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %s%s REVOKE ALL ON TABLES FROM dashboard_reader',
      item.owner,
      CASE WHEN item.namespace <> 0 THEN format(' IN SCHEMA %s', item.namespace::regnamespace) ELSE '' END);
  END LOOP;

  FOR item IN
    SELECT relation, string_agg(quote_ident(column_name), ', ' ORDER BY attnum)
                       FILTER (WHERE NOT withheld) AS readable
    FROM reader_columns GROUP BY relation
  LOOP
    -- Also removes earlier column grants. A grant on the whole table would
    -- cover every column, including later ones.
    EXECUTE format('REVOKE ALL ON %s FROM dashboard_reader', item.relation::regclass);
    IF item.readable IS NOT NULL THEN
      EXECUTE format('GRANT SELECT (%s) ON %s TO dashboard_reader', item.readable, item.relation::regclass);
    END IF;
  END LOOP;

  SELECT string_agg(format('%s.%s', table_name, column_name), ', ') INTO exposed
  FROM reader_columns
  WHERE withheld AND has_column_privilege('dashboard_reader', relation, attnum, 'SELECT');
  IF exposed IS NOT NULL THEN
    RAISE EXCEPTION 'dashboard_reader can still read % through PUBLIC or another role', exposed;
  END IF;
END
$$;

SELECT table_name, string_agg(column_name, ', ' ORDER BY attnum) AS withheld_columns
FROM reader_columns WHERE withheld GROUP BY table_name ORDER BY table_name;
