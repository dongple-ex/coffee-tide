CREATE OR REPLACE FUNCTION public.search_knowledge_archive(
  p_query TEXT,
  p_terms TEXT[] DEFAULT '{}'::TEXT[],
  p_limit INTEGER DEFAULT 20
)
RETURNS TABLE (
  archive_id TEXT,
  source_kind TEXT,
  source_id TEXT,
  title TEXT,
  doc_type TEXT,
  content_hash TEXT,
  source_created_at TIMESTAMPTZ,
  source_updated_at TIMESTAMPTZ,
  archived_at TIMESTAMPTZ,
  version BIGINT,
  chunk_count INTEGER,
  content_provider TEXT,
  drive_file_id TEXT,
  drive_url TEXT,
  privacy_scope TEXT,
  ai_policy TEXT,
  keywords TEXT[],
  excerpt TEXT,
  score REAL
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  expanded_query TSQUERY;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'authentication required';
  END IF;

  IF trim(COALESCE(p_query, '')) = '' THEN
    RETURN QUERY
    SELECT
      document.id,
      document.source_kind,
      document.source_id,
      document.title,
      document.doc_type,
      document.content_hash,
      document.source_created_at,
      document.source_updated_at,
      document.archived_at,
      document.version,
      document.chunk_count,
      document.content_provider,
      document.drive_file_id,
      document.drive_url,
      document.privacy_scope,
      document.ai_policy,
      document.keywords,
      COALESCE(
        NULLIF(left(document.content_text, 300), ''),
        (
          SELECT left(first_chunk.content_text, 300)
          FROM public.knowledge_archive_chunks AS first_chunk
          WHERE first_chunk.user_id = document.user_id
            AND first_chunk.archive_id = document.id
          ORDER BY first_chunk.ordinal ASC
          LIMIT 1
        ),
        ''
      ),
      0::REAL
    FROM public.knowledge_archive_documents AS document
    WHERE document.user_id = auth.uid()
      AND document.ai_policy = 'cloud_allowed'
      AND document.privacy_scope <> 'local_only'
    ORDER BY document.archived_at DESC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 20), 1), 50);
    RETURN;
  END IF;

  SELECT to_tsquery('simple', string_agg(term || ':*', ' | '))
  INTO expanded_query
  FROM (
    SELECT DISTINCT lower(raw_term) AS term
    FROM unnest(COALESCE(p_terms, '{}'::TEXT[])) AS raw_term
    WHERE raw_term ~ '^[[:alnum:]_가-힣]{2,80}$'
  ) AS safe_terms;
  IF expanded_query IS NULL THEN
    expanded_query := websearch_to_tsquery('simple', p_query);
  END IF;

  RETURN QUERY
  WITH search_query AS (
    SELECT expanded_query AS value
  ), ranked AS (
    SELECT
      document.id AS archive_id,
      document.source_kind,
      document.source_id,
      document.title,
      document.doc_type,
      document.content_hash,
      document.source_created_at,
      document.source_updated_at,
      document.archived_at,
      document.version,
      document.chunk_count,
      document.content_provider,
      document.drive_file_id,
      document.drive_url,
      document.privacy_scope,
      document.ai_policy,
      document.keywords,
      chunk.content_text AS excerpt,
      (ts_rank_cd(document.search_document, search_query.value) * 1.7
        + ts_rank_cd(chunk.search_document, search_query.value)
        + CASE WHEN document.keywords && COALESCE(p_terms, '{}'::TEXT[]) THEN 0.35 ELSE 0 END)::REAL AS score,
      row_number() OVER (
        PARTITION BY document.id
        ORDER BY
          ts_rank_cd(document.search_document, search_query.value) * 1.7
            + ts_rank_cd(chunk.search_document, search_query.value)
            + CASE WHEN document.keywords && COALESCE(p_terms, '{}'::TEXT[]) THEN 0.35 ELSE 0 END DESC,
          chunk.ordinal ASC
      ) AS result_order
    FROM public.knowledge_archive_documents AS document
    JOIN public.knowledge_archive_chunks AS chunk
      ON chunk.user_id = document.user_id AND chunk.archive_id = document.id
    CROSS JOIN search_query
    WHERE document.user_id = auth.uid()
      AND document.ai_policy = 'cloud_allowed'
      AND document.privacy_scope <> 'local_only'
      AND (
        document.search_document @@ search_query.value
        OR chunk.search_document @@ search_query.value
        OR document.keywords && COALESCE(p_terms, '{}'::TEXT[])
      )
  )
  SELECT
    ranked.archive_id,
    ranked.source_kind,
    ranked.source_id,
    ranked.title,
    ranked.doc_type,
    ranked.content_hash,
    ranked.source_created_at,
    ranked.source_updated_at,
    ranked.archived_at,
    ranked.version,
    ranked.chunk_count,
    ranked.content_provider,
    ranked.drive_file_id,
    ranked.drive_url,
    ranked.privacy_scope,
    ranked.ai_policy,
    ranked.keywords,
    left(ranked.excerpt, 300),
    ranked.score
  FROM ranked
  WHERE ranked.result_order = 1
  ORDER BY ranked.score DESC, ranked.archived_at DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 20), 1), 50);
END;
$$;
