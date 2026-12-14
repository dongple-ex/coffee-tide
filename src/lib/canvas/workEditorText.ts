import type { CanvasDocument } from "./types";
import { snapshotDocument } from "./workCanvas";
import { documentEqual } from "./workEditor";

export interface WorkRange {
  start: number;
  end: number;
}

export interface WorkHistory {
  undo: CanvasDocument[];
  redo: CanvasDocument[];
}

export type WorkFormat = "heading" | "bullet" | "bold" | "italic";

export function textareaText(raw: string): string {
  return raw.replace(/\r\n?/g, "\n");
}

function validOffsets(text: string, range: WorkRange): boolean {
  return Number.isSafeInteger(range?.start) && Number.isSafeInteger(range.end) &&
    range.start >= 0 && range.start <= range.end && range.end <= text.length;
}

export function rawRange(raw: string, selection: WorkRange): WorkRange {
  if (!validOffsets(textareaText(raw), selection)) { throw new Error("화면에서 범위를 다시 선택해 주세요."); }
  let { start, end } = selection;
  for (let i = 0; i < end; i++) {
    if (raw[i] === "\r" && raw[i + 1] === "\n") {
      if (i < start) { start++; }
      end++;
      i++;
    }
  }
  return { start, end };
}

export function textareaRange(raw: string, selection: WorkRange): WorkRange {
  const { start, end } = selection;
  if (!validOffsets(raw, selection) || [start, end].some(i => raw[i - 1] === "\r" && raw[i] === "\n")) {
    throw new Error("원문에서 줄바꿈을 포함하여 다시 선택해 주세요.");
  }
  return { start: textareaText(raw.slice(0, start)).length, end: textareaText(raw.slice(0, end)).length };
}

export function updateTextarea(raw: string, displayValue: string): string {
  const previous = textareaText(raw);
  const next = textareaText(displayValue);
  if (previous === next) { return raw; }
  if (previous === raw) { return next; }
  let start = 0;
  while (start < previous.length && previous[start] === next[start]) { start++; }
  let end = previous.length;
  let nextEnd = next.length;
  while (end > start && nextEnd > start && previous[end - 1] === next[nextEnd - 1]) { end--; nextEnd--; }
  const span = rawRange(raw, { start, end });
  const removed = raw.slice(span.start, span.end).match(/\r\n|[\r\n]/g) ?? [];
  const prefix = raw.slice(0, span.start);
  const suffix = raw.slice(span.end);
  const separator = removed.at(-1) ?? suffix.match(/\r\n|[\r\n]/)?.[0] ?? prefix.match(/\r\n|[\r\n]/g)?.at(-1) ?? "\n";
  const join = (a: string, b: string) => a.endsWith("\r") && b.startsWith("\n") ? a + "\r" + b : a + b;
  const lines = next.slice(start, nextEnd).split("\n");
  let result = prefix + lines[0];
  for (let i = 1; i < lines.length; i++) {
    result = join(result, removed[i - 1] ?? separator) + lines[i];
  }
  return join(result, suffix);
}

const graphemes = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("ko", { granularity: "grapheme" }) : null;

function graphemeRange(raw: string, range: WorkRange): boolean {
  if (!validOffsets(raw, range) || !graphemes || /[\ud800-\udfff]/u.test(raw)) { return false; }
  const segments = graphemes.segment(raw);
  return [range.start, range.end].every(i => i === raw.length || segments.containing(i)?.index === i);
}

function inlineRange(line: string, start: number, end: number): boolean {
  const opens = new Map<string, number>();
  let linkStart = -1;
  let depth = 0;
  const markers = /\\.|[|[\]()!]|\*+|_+|`+|~+/g;
  for (const match of line.matchAll(markers)) {
    const marker = match[0];
    const at = match.index;
    const after = at + marker.length;
    const touches = start < after && end > at;
    if (marker[0] === "\\") {
      if (touches && (start > at || end < after)) { return false; }
      continue;
    }
    if (marker === "|") {
      if (touches) { return false; }
      continue;
    }
    if (marker === "!" && line[after] !== "[") { continue; }
    if (marker === "(" || marker === ")") {
      if (marker === "(" && (depth || line[at - 1] === "]")) {
        if (!depth) { linkStart = at; }
        depth++;
      } else if (marker === ")" && depth) {
        depth--;
        if (!depth && start < after && end > linkStart) { return false; }
      }
      continue;
    }
    if (["[", "]", "!"].includes(marker)) {
      if (touches) { return false; }
      continue;
    }
    if (marker === "~") { continue; }
    if ((start > at && start < after) || (end > at && end < after)) { return false; }
    const opening = opens.get(marker);
    if (opening === undefined) { opens.set(marker, at); }
    else {
      if (marker[0] === "`" && start < after && end > opening) { return false; }
      const openingSelected = start <= opening && end > opening;
      if (openingSelected !== touches) { return false; }
      opens.delete(marker);
    }
  }
  if (depth && end > linkStart) { return false; }
  return Array.from(opens.values()).every(at => end <= at || start > at);
}

function* markdownLines(raw: string, end: number) {
  let fence = "";
  for (const match of raw.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g)) {
    if (match.index > end) { break; }
    const line = match[0].replace(/[\r\n]+$/, "");
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
    const inCode = Boolean(fence || marker);
    if (marker) {
      if (!fence) { fence = marker; }
      else if (marker.startsWith(fence)) { fence = ""; }
    }
    yield { offset: match.index, length: match[0].length, line, inCode };
  }
}

export function safeRange(raw: string, range: WorkRange, composing = false, rangeCount = 1): boolean {
  if (composing || rangeCount !== 1 || !graphemeRange(raw, range) || range.start === range.end) { return false; }
  const { start, end } = range;
  for (const { offset, length, line, inCode } of markdownLines(raw, end - 1)) {
    if (offset + length <= start) { continue; }
    if (inCode || /^(?: {4}|\t)/.test(line) || /^([ \t]*[-*_]){3,}[ \t]*$/.test(line)) { return false; }
    const from = Math.max(0, start - offset);
    const to = Math.min(line.length, end - offset);
    const prefix = line.match(/^[ \t]*(?:#{1,6}|>|[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/)?.[0];
    if (prefix && from < prefix.length) { return false; }
    if (line.includes("|") && (start < offset || end > offset + line.length ||
      /^[| \t:-]+$/.test(line))) { return false; }
    if (!inlineRange(line, from, to)) { return false; }
  }
  return true;
}

function escapedAt(text: string, offset: number): boolean {
  let index = offset;
  while (index > 0 && text[index - 1] === "\\") { index--; }
  return (offset - index) % 2 !== 0;
}

export function formatWorkText(raw: string, selection: WorkRange, format: WorkFormat) {
  const { start, end } = selection;
  const chosen = raw.slice(start, end);
  if (!graphemeRange(raw, selection) || /[\r\n]/.test(chosen)) {
    throw new Error("한 문단 안에서 글자가 잘리지 않도록 다시 선택해 주세요.");
  }
  if (format === "bold" || format === "italic") {
    if (!safeRange(raw, selection) || !chosen.trim()) { throw new Error("서식을 적용할 문구를 다시 선택해 주세요."); }
    const mark = format === "bold" ? "**" : "_";
    const n = mark.length;
    const wrapped = start >= n && raw.slice(start - n, start) === mark && raw.slice(end, end + n) === mark;
    const adjacent = wrapped ? raw[start - n - 1] === mark[0] || raw[end + n] === mark[0]
      : raw[start - 1] === mark[0] || raw[end] === mark[0];
    if (adjacent || escapedAt(raw, wrapped ? start - n : start) || escapedAt(raw, end)
      || chosen.includes(mark[0]) || chosen.includes("`")) {
      throw new Error("복잡한 서식은 원문에서 수정해 주세요.");
    }
    const content = wrapped ? raw.slice(0, start - n) + chosen + raw.slice(end + n)
      : raw.slice(0, start) + mark + chosen + mark + raw.slice(end);
    const delta = wrapped ? -n : n;
    return { content, selection: { start: start + delta, end: end + delta } };
  }
  let offset = 0;
  let line = "";
  for (const block of markdownLines(raw, start)) {
    if (block.offset + block.length <= start && block.offset + block.line.length < start) { continue; }
    if (block.inCode || block.line.includes("|") || /^(?: {4}|\t)/.test(block.line)) {
      throw new Error("표와 코드는 원문에서 수정해 주세요.");
    }
    offset = block.offset;
    line = block.line;
    break;
  }
  const prefix = format === "heading" ? "## " : "- ";
  const current = line.match(/^(?:#{1,6}|[-*+]) /)?.[0] ?? "";
  const replacement = current === prefix ? "" : prefix;
  const move = (i: number) => Math.max(offset, i - current.length) + replacement.length;
  return {
    content: raw.slice(0, offset) + replacement + raw.slice(offset + current.length),
    selection: { start: move(start), end: move(end) },
  };
}

const maximumSteps = 30;
const maximumBytes = 2 * 1024 * 1024;
const historyBytes = new WeakMap<CanvasDocument, number>();
const encoder = new TextEncoder();
const emptyBytes = encoder.encode(JSON.stringify({ undo: [], redo: [] })).byteLength;

function historySnapshot(doc: CanvasDocument) {
  const copy = Object.freeze(snapshotDocument(doc));
  historyBytes.set(copy, encoder.encode(JSON.stringify(copy)).byteLength);
  return copy;
}

function stackBytes(stack: CanvasDocument[]) {
  return stack.reduce((bytes, entry, index) =>
    bytes + (index ? 1 : 0) + (historyBytes.get(entry) ?? encoder.encode(JSON.stringify(entry)).byteLength), 0);
}

function trimHistory(undo: CanvasDocument[], redo: CanvasDocument[]): WorkHistory {
  const history = { undo: undo.slice(-maximumSteps), redo: redo.slice(-maximumSteps) };
  while (history.undo.length + history.redo.length > maximumSteps ||
      emptyBytes + stackBytes(history.undo) + stackBytes(history.redo) > maximumBytes) {
    if (history.undo.length >= history.redo.length) { history.undo.shift(); }
    else { history.redo.shift(); }
  }
  return history;
}

export function pushHistory(history: WorkHistory, before: CanvasDocument, after: CanvasDocument): WorkHistory {
  if (before.id !== after.id) { return { undo: [], redo: [] }; }
  if (documentEqual(before, after)) { return history; }
  return trimHistory([...history.undo, historySnapshot(before)], []);
}

function travel(history: WorkHistory, current: CanvasDocument, direction: "undo" | "redo") {
  const previous = history[direction].at(-1);
  if (!previous) { return { history, document: current }; }
  if (previous.id !== current.id) { return { history: { undo: [], redo: [] }, document: current }; }
  const opposite = direction === "undo" ? "redo" : "undo";
  const entries = { ...history, [direction]: history[direction].slice(0, -1), [opposite]: [...history[opposite], historySnapshot(current)] };
  const document = { ...current, title: previous.title, type: previous.type, content: previous.content };
  return { history: trimHistory(entries.undo, entries.redo), document };
}

export function undoHistory(history: WorkHistory, current: CanvasDocument) {
  return travel(history, current, "undo");
}

export function redoHistory(history: WorkHistory, current: CanvasDocument) {
  return travel(history, current, "redo");
}
