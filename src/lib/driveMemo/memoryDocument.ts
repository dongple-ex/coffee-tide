import "server-only";

import { evaluateMemoryCandidate } from "@/lib/companion/memoryPolicy";
import { digest, MemoError } from "./common";
import { choiceLabel, durations, preferences, type MemoryItem, type Selection } from "./memoryPolicy";

const policyVersion = 1;
const day = 86_400_000;
const maxItems = Object.keys(preferences).length;
type RecordItem = MemoryItem & { operation: string };

function uuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

function validTime(time: number) {
  return Number.isSafeInteger(time) && time >= 0 && Number.isFinite(new Date(time).getTime());
}

function allowed({ key, value, days }: Selection) {
  const label = choiceLabel(key, value);
  if (!label || !durations.some(duration => duration === days)) { return false; }
  const check = evaluateMemoryCandidate(`${preferences[key].label} ${label}`);
  return check.isEligible && check.type === "preference" && check.sensitivity === "normal";
}

export function validateSelection(input: unknown): Selection {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 3 ||
      !["key", "value", "days"].every(field => Object.hasOwn(input, field))) {
    throw new MemoError("invalid");
  }
  const { key, value, days } = input as Selection;
  if (!allowed({ key, value, days })) { throw new MemoError("invalid"); }
  return { key, value, days };
}

function publicItem({ key, value, days, id, revision, approvedAt, expiresAt }: MemoryItem): MemoryItem {
  return { key, value, days, id, revision, approvedAt, expiresAt };
}

function serialize(epoch: string, records: RecordItem[]) {
  const items = records.map(item => {
    const approval = {
      ...publicItem(item), operation: item.operation, source: "direct_selection", purpose: "private_storage_and_review",
    };
    return { ...approval, digest: digest(JSON.stringify([policyVersion, epoch, approval])) };
  });
  return JSON.stringify({ policyVersion, epoch, items });
}

function activeRecords(text: string, epoch: string, now: number): RecordItem[] {
  if (!uuid(epoch) || !validTime(now)) { throw new MemoError("permission"); }
  if (text === "") { return []; }
  let doc: { epoch: string; items: RecordItem[] };
  try {
    doc = JSON.parse(text);
  } catch {
    throw new MemoError("permission");
  }
  if (!uuid(doc?.epoch) || !Array.isArray(doc.items) || !doc.items.length || doc.items.length > maxItems) {
    throw new MemoError("permission");
  }
  const { items } = doc;
  for (const item of items) {
    if (!item || !allowed(item) || !uuid(item.id) || !uuid(item.operation) ||
        !Number.isSafeInteger(item.revision) || item.revision < 1 ||
        (item.revision === 1) !== (item.id === item.operation) ||
        !validTime(item.approvedAt) || item.approvedAt > now || !validTime(item.expiresAt) ||
        item.expiresAt !== item.approvedAt + item.days * day) {
      throw new MemoError("permission");
    }
  }
  if (new Set(items.map(item => item.key)).size !== items.length ||
      new Set(items.map(item => item.id)).size !== items.length ||
      new Set(items.map(item => item.operation)).size !== items.length ||
      serialize(doc.epoch, items) !== text) {
    throw new MemoError("permission");
  }
  return doc.epoch === epoch ? items.filter(item => now < item.expiresAt) : [];
}

export function visibleMemories(text: string, epoch: string, now: number): MemoryItem[] {
  return activeRecords(text, epoch, now).map(publicItem);
}

export function updateMemory(text: string, epoch: string, selection: Selection, approvedAt: number, operation: string): string {
  const next = validateSelection(selection);
  const expiresAt = approvedAt + next.days * day;
  if (!uuid(operation) || !validTime(approvedAt) || !validTime(expiresAt)) { throw new MemoError("invalid"); }
  const records = activeRecords(text, epoch, approvedAt);
  const previous = records.find(item => item.key === next.key);
  if (previous?.operation === operation && previous.value === next.value &&
      previous.days === next.days && previous.approvedAt === approvedAt) {
    return text;
  }
  const revision = (previous?.revision ?? 0) + 1;
  if (!Number.isSafeInteger(revision) || records.some(item => item.id === operation || item.operation === operation)) {
    throw new MemoError("conflict");
  }
  const item = { ...next, id: previous?.id ?? operation, revision, approvedAt, expiresAt, operation };
  return serialize(epoch, [...records.filter(record => record !== previous), item]);
}
