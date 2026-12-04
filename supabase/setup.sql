BEGIN;
CREATE OR REPLACE FUNCTION public.ledger_integer(v jsonb, lo numeric, hi numeric)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RETURN COALESCE(jsonb_typeof(v) = 'number' AND (v #>> '{}')::numeric BETWEEN lo AND hi
    AND trunc((v #>> '{}')::numeric) = (v #>> '{}')::numeric, false);
EXCEPTION WHEN OTHERS THEN RETURN false;
END $$;

CREATE OR REPLACE FUNCTION public.ledger_date(v text, business boolean DEFAULT false)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RETURN COALESCE(v ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND to_char(v::date, 'YYYY-MM-DD') = v
    AND (NOT business OR v::date <= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date), false);
EXCEPTION WHEN OTHERS THEN RETURN false;
END $$;

CREATE OR REPLACE FUNCTION public.ledger_timestamp(v jsonb)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE s text := v #>> '{}';
BEGIN
  RETURN COALESCE(jsonb_typeof(v) = 'string' AND length(s)<=40
    AND s ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]+)?)?Z$'
    AND public.ledger_date(left(s, 10)) AND isfinite(s::timestamptz), false);
EXCEPTION WHEN OTHERS THEN RETURN false;
END $$;

CREATE OR REPLACE FUNCTION public.ledger_valid(k text, b jsonb)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE keys text[]; field text;
BEGIN
  IF k NOT IN ('trades', 'price-guides') OR jsonb_typeof(b) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
  keys := ARRAY['id','name','category','note','version','deletedAt'];
  IF k = 'trades' THEN keys := keys || ARRAY['boughtAt','buyCents','inShipCents','soldAt','sellCents','outShipCents'];
  ELSE keys := keys || ARRAY['minCents','maxCents']; END IF;
  IF NOT (b ?& keys) OR b - keys <> '{}'::jsonb THEN RETURN false; END IF;
  IF jsonb_typeof(b->'id') <> 'string' OR b->>'id' !~ '^[a-zA-Z0-9_-]{1,100}$'
    OR NOT public.ledger_integer(b->'version', 1, 9007199254740991) THEN RETURN false; END IF;
  FOREACH field IN ARRAY ARRAY['name','category','note'] LOOP
    IF jsonb_typeof(b->field) <> 'string' OR length(b->>field) > (CASE field WHEN 'name' THEN 80 WHEN 'category' THEN 40 ELSE 500 END)
      OR (field <> 'note' AND length(btrim(b->>field)) = 0) THEN RETURN false; END IF;
  END LOOP;
  IF b->'deletedAt' <> 'null'::jsonb AND NOT public.ledger_timestamp(b->'deletedAt') THEN RETURN false; END IF;
  IF k = 'price-guides' THEN
    RETURN public.ledger_integer(b->'minCents',0,999999999) AND public.ledger_integer(b->'maxCents',0,999999999)
      AND (b->>'minCents')::numeric <= (b->>'maxCents')::numeric;
  END IF;
  IF jsonb_typeof(b->'boughtAt') <> 'string' OR NOT public.ledger_date(b->>'boughtAt', true) THEN RETURN false; END IF;
  FOREACH field IN ARRAY ARRAY['buyCents','inShipCents','outShipCents'] LOOP
    IF NOT public.ledger_integer(b->field,0,999999999) THEN RETURN false; END IF;
  END LOOP;
  IF b->'soldAt' = 'null'::jsonb THEN RETURN b->'sellCents' = 'null'::jsonb AND (b->>'outShipCents')::numeric = 0; END IF;
  RETURN jsonb_typeof(b->'soldAt') = 'string' AND public.ledger_date(b->>'soldAt', true)
    AND b->>'soldAt' >= b->>'boughtAt' AND public.ledger_integer(b->'sellCents',0,999999999);
EXCEPTION WHEN OTHERS THEN RETURN false;
END $$;

CREATE TABLE IF NOT EXISTS public.ledger_meta (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0)
);
CREATE TABLE IF NOT EXISTS public.ledger_records (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('trades','price-guides')),
  id text NOT NULL,
  body jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, kind, id),
  CHECK (public.ledger_valid(kind, body)),
  CHECK (id = body->>'id')
);
CREATE TABLE IF NOT EXISTS public.ledger_allowed_emails (
  email text PRIMARY KEY CHECK (email = lower(btrim(email)) AND length(email) BETWEEN 3 AND 254)
);
ALTER TABLE public.ledger_allowed_emails ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ledger_allowed_emails FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE FUNCTION public.ledger_can_access()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM auth.users account JOIN public.ledger_allowed_emails allowed ON allowed.email=lower(account.email)
    WHERE account.id=auth.uid() AND account.email_confirmed_at IS NOT NULL)
$$;
ALTER TABLE public.ledger_meta ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_records ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ledger_meta_read ON public.ledger_meta;
CREATE POLICY ledger_meta_read ON public.ledger_meta FOR SELECT TO authenticated USING (user_id = auth.uid() AND (SELECT public.ledger_can_access()));
DROP POLICY IF EXISTS ledger_records_read ON public.ledger_records;
CREATE POLICY ledger_records_read ON public.ledger_records FOR SELECT TO authenticated USING (user_id = auth.uid() AND (SELECT public.ledger_can_access()));
REVOKE ALL ON public.ledger_meta, public.ledger_records FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ledger_meta, public.ledger_records TO authenticated;

CREATE OR REPLACE FUNCTION public.ledger_snapshot(owner_id uuid)
RETURNS jsonb LANGUAGE sql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT jsonb_build_object('revision', (SELECT revision FROM public.ledger_meta WHERE user_id = auth.uid() AND user_id = owner_id),
    'data', jsonb_build_object('version',1,
      'guides',COALESCE(jsonb_agg(body ORDER BY created_at DESC,id) FILTER (WHERE kind='price-guides' AND body->'deletedAt'='null'::jsonb),'[]'::jsonb),
      'trades',COALESCE(jsonb_agg(body ORDER BY body->>'boughtAt' DESC,id) FILTER (WHERE kind='trades' AND body->'deletedAt'='null'::jsonb),'[]'::jsonb)),
    'deletedGuides',COALESCE(jsonb_agg(body ORDER BY id) FILTER (WHERE kind='price-guides' AND body->'deletedAt'<>'null'::jsonb),'[]'::jsonb),
    'deletedTrades',COALESCE(jsonb_agg(body ORDER BY id) FILTER (WHERE kind='trades' AND body->'deletedAt'<>'null'::jsonb),'[]'::jsonb),'mode','cloud')
  FROM public.ledger_records WHERE user_id = auth.uid() AND user_id = owner_id
$$;

CREATE OR REPLACE FUNCTION public.ledger_assert_capacity(extra_bytes bigint DEFAULT 0)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF (SELECT COALESCE(sum(octet_length((body-ARRAY['deletedAt','version'])::text)+128),0) FROM public.ledger_records WHERE user_id=auth.uid())+extra_bytes>3670016 THEN
    RAISE EXCEPTION USING ERRCODE='PT413', MESSAGE='Ledger exceeds the Vercel response capacity'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.ledger_request(
  p_action text, p_kind text DEFAULT NULL, p_id text DEFAULT NULL,
  p_body jsonb DEFAULT NULL, p_query jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  owner_id uuid := auth.uid(); rev bigint; prior jsonb; result jsonb; next_body jsonb;
  page_no integer := 1; search_text text := ''; cat text := ''; state text := 'all'; date_field text := 'boughtAt';
  start_day text; end_day text; field text; k text; entry jsonb; additions jsonb := '[]';
  skipped integer := 0; ng integer := 0; nt integer := 0; dry_run boolean := false;
BEGIN
  IF owner_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='PT401', MESSAGE='Authentication required'; END IF;
  IF NOT public.ledger_can_access() THEN RAISE EXCEPTION USING ERRCODE='PT403', MESSAGE='Verified allowlisted account required'; END IF;
  INSERT INTO public.ledger_meta(user_id) VALUES (owner_id) ON CONFLICT (user_id) DO NOTHING;
  SELECT revision INTO rev FROM public.ledger_meta WHERE user_id = auth.uid() FOR UPDATE;
  IF p_action IS NULL OR p_action NOT IN ('revision','snapshot','list','summary','create','edit','delete','restore','import') THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Unknown action'; END IF;
  IF jsonb_typeof(p_query) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid query'; END IF;
  IF p_action = 'revision' THEN RETURN jsonb_build_object('revision', rev); END IF;
  IF p_action = 'snapshot' THEN RETURN public.ledger_snapshot(owner_id); END IF;
  IF p_action IN ('list','create','edit','delete','restore') AND (p_kind IS NULL OR p_kind NOT IN ('trades','price-guides')) THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid kind'; END IF;

  IF p_action IN ('list','summary') THEN
    IF p_query - ARRAY['page','pageSize','q','category','status','dateType','start','end'] <> '{}'::jsonb THEN
      RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Unknown query fields'; END IF;
    IF p_query ? 'start' THEN
      IF jsonb_typeof(p_query->'start') <> 'string' OR NOT public.ledger_date(p_query->>'start') THEN RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid start'; END IF;
      start_day := p_query->>'start';
    END IF;
    IF p_query ? 'end' THEN
      IF jsonb_typeof(p_query->'end') <> 'string' OR NOT public.ledger_date(p_query->>'end') THEN RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid end'; END IF;
      end_day := p_query->>'end';
    END IF;
    IF start_day IS NOT NULL AND end_day IS NOT NULL AND (start_day > end_day OR end_day::date-start_day::date > 3660) THEN
      RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Range must be ordered and at most ten years'; END IF;
  END IF;
  IF p_action = 'list' THEN
    IF p_query ? 'page' THEN
      IF jsonb_typeof(p_query->'page') NOT IN ('number','string') OR p_query->>'page' !~ '^[0-9]{1,3}$'
        OR (p_query->>'page')::integer NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid page'; END IF;
      page_no := (p_query->>'page')::integer;
    END IF;
    IF p_query ? 'pageSize' AND p_query->'pageSize' NOT IN ('50'::jsonb,'"50"'::jsonb) THEN RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='pageSize is 50'; END IF;
    FOREACH field IN ARRAY ARRAY['q','category','status','dateType'] LOOP
      IF p_query ? field AND jsonb_typeof(p_query->field) <> 'string' THEN RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid filter'; END IF;
    END LOOP;
    search_text := COALESCE(p_query->>'q',''); cat := COALESCE(p_query->>'category','');
    state := COALESCE(p_query->>'status','all'); date_field := COALESCE(p_query->>'dateType','boughtAt');
    IF length(search_text)>100 OR length(cat)>40 OR state NOT IN ('all','stock','sold') OR date_field NOT IN ('boughtAt','soldAt') THEN
      RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid filter'; END IF;
    search_text := '%' || replace(replace(replace(search_text, E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_') || '%';
    WITH filtered AS (
      SELECT body,id,created_at FROM public.ledger_records WHERE user_id=auth.uid() AND kind=p_kind AND body->'deletedAt'='null'::jsonb
        AND ((body->>'name')||' '||(body->>'category')||' '||(body->>'note')) ILIKE search_text ESCAPE E'\\'
        AND (cat='' OR body->>'category'=cat)
        AND (p_kind<>'trades' OR ((state='all' OR (state='stock' AND body->'soldAt'='null'::jsonb) OR (state='sold' AND body->'soldAt'<>'null'::jsonb))
          AND (start_day IS NULL OR body->>date_field>=start_day) AND (end_day IS NULL OR body->>date_field<=end_day)))
    ), paged AS (
      SELECT * FROM filtered ORDER BY CASE WHEN p_kind='trades' THEN body->>'boughtAt' END DESC, CASE WHEN p_kind='price-guides' THEN created_at END DESC,id LIMIT 50 OFFSET (page_no-1)*50
    ) SELECT jsonb_build_object('rows',COALESCE((SELECT jsonb_agg(body ORDER BY CASE WHEN p_kind='trades' THEN body->>'boughtAt' END DESC, CASE WHEN p_kind='price-guides' THEN created_at END DESC,id) FROM paged),'[]'::jsonb),
      'total',(SELECT count(*) FROM filtered),'page',page_no,'pageSize',50) INTO result;
    RETURN result;
  END IF;
  IF p_action = 'summary' THEN
    IF start_day IS NULL OR end_day IS NULL OR p_query - ARRAY['start','end'] <> '{}'::jsonb THEN RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Summary requires start/end'; END IF;
    WITH active AS (
      SELECT body->>'name' AS name,body->>'category' AS category,body->>'boughtAt' AS bought,body->>'soldAt' AS sold,
        (body->>'buyCents')::bigint+(body->>'inShipCents')::bigint AS cost,(body->>'sellCents')::bigint AS sale,
        (body->>'sellCents')::bigint-(body->>'buyCents')::bigint-(body->>'inShipCents')::bigint-(body->>'outShipCents')::bigint AS profit
      FROM public.ledger_records WHERE user_id=auth.uid() AND kind='trades' AND body->'deletedAt'='null'::jsonb
    ), incoming AS (SELECT * FROM active WHERE bought BETWEEN start_day AND end_day),
    outgoing AS (SELECT * FROM active WHERE sold BETWEEN start_day AND end_day),
    ranking AS (SELECT name,category,count(*) AS count,sum(sale) AS revenue,sum(profit) AS profit FROM outgoing GROUP BY name,category),
    events AS (
      SELECT bought AS day,1::bigint AS ic,cost AS purchase,0::bigint AS oc,0::bigint AS revenue,0::bigint AS profit FROM incoming
      UNION ALL SELECT sold,0,0,1,sale,profit FROM outgoing
    ), days AS (SELECT day,sum(ic) AS ic,sum(purchase) AS purchase,sum(oc) AS oc,sum(revenue) AS revenue,sum(profit) AS profit FROM events GROUP BY day)
    SELECT jsonb_build_object('incomingCount',(SELECT count(*) FROM incoming),'purchase',COALESCE((SELECT sum(cost) FROM incoming),0),
      'outgoingCount',(SELECT count(*) FROM outgoing),'revenue',COALESCE((SELECT sum(sale) FROM outgoing),0),'totalProfit',COALESCE((SELECT sum(profit) FROM outgoing),0),
      'ranking',COALESCE((SELECT jsonb_agg(to_jsonb(ranking) ORDER BY count DESC,revenue DESC,category,name) FROM ranking),'[]'::jsonb),
      'days',COALESCE((SELECT jsonb_agg(jsonb_build_object('day',day,'incomingCount',ic,'purchase',purchase,'outgoingCount',oc,'revenue',revenue,'totalProfit',profit) ORDER BY day DESC) FROM days),'[]'::jsonb),'revision',rev) INTO result;
    RETURN result;
  END IF;

  IF p_action = 'import' THEN
    IF p_query - 'dryRun' <> '{}'::jsonb OR (p_query ? 'dryRun' AND jsonb_typeof(p_query->'dryRun') <> 'boolean') THEN RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid dryRun'; END IF;
    dry_run := COALESCE((p_query->>'dryRun')::boolean,false);
    IF jsonb_typeof(p_body) IS DISTINCT FROM 'object' OR NOT (p_body ?& ARRAY['version','guides','trades']) OR p_body->'version' IS DISTINCT FROM '1'::jsonb
      OR p_body - ARRAY['version','exportedAt','guides','trades','deletedGuides','deletedTrades'] <> '{}'::jsonb
      OR (p_body ? 'exportedAt' AND NOT public.ledger_timestamp(p_body->'exportedAt')) THEN RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid backup'; END IF;
    FOREACH field IN ARRAY ARRAY['guides','deletedGuides','trades','deletedTrades'] LOOP
      IF jsonb_typeof(COALESCE(p_body->field,'[]'::jsonb)) <> 'array' THEN RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Backup arrays required'; END IF;
    END LOOP;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('kind',kind,'body',body,'archived',archived)),'[]'::jsonb) INTO additions FROM (
      SELECT 'price-guides' AS kind,value AS body,false AS archived FROM jsonb_array_elements(p_body->'guides')
      UNION ALL SELECT 'price-guides',value,true FROM jsonb_array_elements(COALESCE(p_body->'deletedGuides','[]'::jsonb))
      UNION ALL SELECT 'trades',value,false FROM jsonb_array_elements(p_body->'trades')
      UNION ALL SELECT 'trades',value,true FROM jsonb_array_elements(COALESCE(p_body->'deletedTrades','[]'::jsonb))
    ) incoming;
    FOR entry IN SELECT value FROM jsonb_array_elements(additions) LOOP
      IF NOT public.ledger_valid(entry->>'kind',entry->'body') OR (entry->>'archived')::boolean <> (entry->'body'->'deletedAt'<>'null'::jsonb) THEN
        RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid backup record'; END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(additions) GROUP BY value->>'kind',value->'body'->>'id' HAVING count(*)>1) THEN
      RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Duplicate backup record'; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(additions) incoming JOIN public.ledger_records existing
      ON existing.user_id=auth.uid() AND existing.kind=incoming.value->>'kind' AND existing.id=incoming.value->'body'->>'id'
      WHERE existing.body-'version' <> (incoming.value->'body')-'version') THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Import conflicts with existing record'; END IF;
    SELECT count(*) FILTER (WHERE existing.id IS NOT NULL),
      count(*) FILTER (WHERE existing.id IS NULL AND incoming.value->>'kind'='price-guides'),
      count(*) FILTER (WHERE existing.id IS NULL AND incoming.value->>'kind'='trades') INTO skipped,ng,nt
      FROM jsonb_array_elements(additions) incoming LEFT JOIN public.ledger_records existing
        ON existing.user_id=auth.uid() AND existing.kind=incoming.value->>'kind' AND existing.id=incoming.value->'body'->>'id';
    FOREACH k IN ARRAY ARRAY['price-guides','trades'] LOOP
      IF (SELECT count(*) FROM jsonb_array_elements(additions) WHERE value->>'kind'=k)>10000
        OR (SELECT count(*) FROM public.ledger_records WHERE user_id=auth.uid() AND kind=k)
          + (CASE WHEN k='trades' THEN nt ELSE ng END)>10000 THEN RAISE EXCEPTION USING ERRCODE='PT413', MESSAGE='Record limit exceeded'; END IF;
    END LOOP;
    PERFORM public.ledger_assert_capacity((SELECT COALESCE(sum(octet_length(((incoming.value->'body')-ARRAY['deletedAt','version'])::text)+128),0)::bigint
      FROM jsonb_array_elements(additions) incoming WHERE NOT EXISTS (SELECT 1 FROM public.ledger_records existing
        WHERE existing.user_id=auth.uid() AND existing.kind=incoming.value->>'kind' AND existing.id=incoming.value->'body'->>'id')));
    IF NOT dry_run AND ng+nt>0 THEN
      INSERT INTO public.ledger_records(user_id,kind,id,body)
        SELECT auth.uid(),incoming.value->>'kind',incoming.value->'body'->>'id',incoming.value->'body' FROM jsonb_array_elements(additions) incoming
        WHERE NOT EXISTS (SELECT 1 FROM public.ledger_records existing WHERE existing.user_id=auth.uid()
          AND existing.kind=incoming.value->>'kind' AND existing.id=incoming.value->'body'->>'id');
      UPDATE public.ledger_meta SET revision=revision+1 WHERE user_id=auth.uid();
    END IF;
    RETURN jsonb_build_object('guides',ng,'trades',nt,'skipped',skipped,'applied',NOT dry_run);
  END IF;

  IF p_action IN ('create','edit') THEN
    IF NOT public.ledger_valid(p_kind,p_body) OR p_body->'deletedAt'<>'null'::jsonb
      OR (p_action='create' AND p_body->'version'<>'1'::jsonb)
      OR (p_action='edit' AND (p_id IS NULL OR p_id<>p_body->>'id'))
      OR (p_action='create' AND p_id IS NOT NULL AND p_id<>p_body->>'id') THEN RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid record'; END IF;
    p_id := p_body->>'id';
  ELSE
    IF p_id IS NULL OR p_id !~ '^[a-zA-Z0-9_-]{1,100}$' OR jsonb_typeof(p_body) IS DISTINCT FROM 'object'
      OR NOT public.ledger_integer(p_body->'version',1,9007199254740991) OR p_body - 'version' <> '{}'::jsonb THEN RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid mutation'; END IF;
  END IF;
  SELECT body INTO prior FROM public.ledger_records WHERE user_id=auth.uid() AND kind=p_kind AND id=p_id;
  IF p_action='create' THEN
    IF FOUND THEN
      IF prior - 'version' = p_body - 'version' THEN RETURN prior; END IF;
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='ID already exists with different content';
    END IF;
    IF (SELECT count(*) FROM public.ledger_records WHERE user_id=auth.uid() AND kind=p_kind)>=10000 THEN RAISE EXCEPTION USING ERRCODE='PT413', MESSAGE='Record limit exceeded'; END IF;
    INSERT INTO public.ledger_records(user_id,kind,id,body) VALUES (auth.uid(),p_kind,p_id,p_body);
    next_body := p_body;
  ELSE
    IF prior IS NULL OR prior->'version'<>p_body->'version' OR (p_action='restore')<>(prior->'deletedAt'<>'null'::jsonb) THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Record modified, missing or deletion state conflicts'; END IF;
    next_body := CASE WHEN p_action='edit' THEN p_body ELSE jsonb_set(prior,'{deletedAt}',CASE WHEN p_action='delete'
      THEN to_jsonb(to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ELSE 'null'::jsonb END) END;
    next_body := jsonb_set(next_body,'{version}',to_jsonb((prior->>'version')::bigint+1));
    UPDATE public.ledger_records SET body=next_body WHERE user_id=auth.uid() AND kind=p_kind AND id=p_id;
  END IF;
  PERFORM public.ledger_assert_capacity();
  UPDATE public.ledger_meta SET revision=revision+1 WHERE user_id=auth.uid();
  RETURN next_body;
END $$;

REVOKE ALL ON FUNCTION public.ledger_integer(jsonb,numeric,numeric), public.ledger_date(text,boolean),
  public.ledger_timestamp(jsonb), public.ledger_valid(text,jsonb), public.ledger_snapshot(uuid),
  public.ledger_request(text,text,text,jsonb,jsonb), public.ledger_can_access(), public.ledger_assert_capacity(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ledger_request(text,text,text,jsonb,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ledger_can_access() TO authenticated;
COMMIT;
