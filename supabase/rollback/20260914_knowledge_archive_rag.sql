begin;

drop trigger if exists archive_completed_workspace_item_trigger on public.unified_items;
drop function if exists public.archive_completed_workspace_item();
drop function if exists public.search_knowledge_archive(text, text[], integer);
drop function if exists public.upsert_knowledge_archive(jsonb, jsonb);
drop table if exists public.knowledge_archive_chunks;
drop table if exists public.knowledge_archive_documents;

commit;
