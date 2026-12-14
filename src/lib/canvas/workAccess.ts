import type { SupabaseClient } from "@supabase/supabase-js";
import { mapUnifiedItemFromDb } from "../data/mappers";
import { isWorkflowTask } from "../data/itemTypes";
import { isWorkCanvasItem, readBoard, type WorkBoard } from "./workCanvas";
import { documentEqual } from "./workEditor";

export interface WorkReference {
  taskId: string;
  boardItemId: string;
  cardId: string;
  title: string;
  archived: boolean;
}

export async function workReferences(db: SupabaseClient, userId: string, documentId: string): Promise<WorkReference[]> {
  const { data, error } = await db.from("unified_items").select("*")
    .eq("user_id", userId).is("deleted_at", null)
    .contains("attributes", { workCanvas: { cards: [{ document: { id: documentId } }] } }).limit(101);
  if (error || !data || data.length > 100) { throw new Error("문서가 연결된 업무를 확인할 수 없습니다."); }
  const links: WorkReference[] = [];
  for (const row of data) {
    const board = readBoard(mapUnifiedItemFromDb(row));
    if (!board) { throw new Error("문서를 참조하는 캔버스를 확인해 주세요."); }
    for (const card of board.cards) {
      if (card.document?.id === documentId) {
        links.push({ taskId: board.taskId, boardItemId: row.id, cardId: card.id, title: board.title, archived: !!card.archived });
      }
    }
  }
  return links;
}

export async function canChangeWorkDocument(db: SupabaseClient, owner: string, parent: string, before: WorkBoard, after: WorkBoard) {
  const original = new Map(before.cards.map(card => [card.id, card]));
  let target: { cardId: string; id: string; split: boolean } | undefined;
  for (const card of after.cards) {
    const old = original.get(card.id);
    if (!old?.document) { continue; }
    if (!card.document) { return false; }
    const split = old.document.id !== card.document.id;
    const content = !documentEqual(old.document, card.document) || old.title !== card.title;
    const archived = !!old.archived !== !!card.archived;
    if (!split && !content && !archived) { continue; }
    if (target || (content && (old.archived || card.archived || split)) || (split && (archived || old.archived))) {
      return false;
    }
    target = { cardId: card.id, id: card.document.id, split };
  }
  if (!target) { return true; }
  const { data, error } = await db.from("unified_items").select("*").eq("user_id", owner)
    .eq("id", before.taskId).is("deleted_at", null).maybeSingle();
  if (error || !data) { return false; }
  const task = mapUnifiedItemFromDb(data);
  if (!isWorkflowTask(task) || isWorkCanvasItem(task)) { return false; }
  const links = await workReferences(db, owner, target.id);
  if (target.split) { return links.length === 0; }
  return links.length === 1 && links[0].boardItemId === parent && links[0].cardId === target.cardId;
}
