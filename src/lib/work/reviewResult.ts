export interface ReviewResult {
  findings: { text: string; evidenceIds: string[] }[];
  insufficient_evidence: boolean;
}

function validText(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && !/[\u0000\ud800-\udfff]/u.test(value);
}

function pair(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 2;
}

export function parseReviewResult(body: string): ReviewResult | null {
  if (!validText(body)) { return null; }
  let value: unknown;
  try { value = JSON.parse(body); }
  catch { return null; }
  if (!pair(value) || !Array.isArray(value.findings) || typeof value.insufficient_evidence !== "boolean") { return null; }
  const findings: ReviewResult["findings"] = [];
  for (const row of value.findings) {
    if (!pair(row) || !validText(row.text) || !Array.isArray(row.evidenceIds) || row.evidenceIds.length > 18 ||
      row.evidenceIds.some(id => !validText(id) || id.length > 240 || /[\r\n]/.test(id)) ||
      new Set(row.evidenceIds).size !== row.evidenceIds.length) { return null; }
    findings.push({ text: row.text, evidenceIds: row.evidenceIds });
  }
  const missing = !findings.length || findings.some(row => !row.evidenceIds.length);
  return { findings, insufficient_evidence: value.insufficient_evidence || missing };
}

export function reviewEvidenceIds(body: string): string[] {
  const review = parseReviewResult(body);
  return [...new Set(review?.findings.flatMap(row => row.evidenceIds) ?? [])];
}

export function modelReview(answer: string, allowed: ReadonlyMap<string, string>): ReviewResult | null {
  if (!validText(answer)) { return null; }
  const content = answer.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(content);
  let review = parseReviewResult(fenced?.[1] ?? content);
  if (!review) {
    if (Number.isFinite(Number(content)) || /^(?:[\[{"`]|true$|false$|null$)|\b(?:findings|evidenceIds|insufficient_evidence)\b/i.test(content)) { return null; }
    const tokens = Array.from(content.matchAll(/\[([DR]\d+)\]/g), match => match[1]);
    const text = content.replace(/\[[DR]\d+\]/g, "").replace(/[ \t]{2,}/g, " ").trim();
    if (!text || /\[\s*[DR]\s*\d/i.test(text)) { return null; }
    review = { findings: [{ text, evidenceIds: tokens }], insufficient_evidence: !tokens.length };
  }
  for (const row of review.findings) {
    const ids: string[] = [];
    for (const token of row.evidenceIds) {
      const id = allowed.get(token);
      if (!id || ids.includes(id)) { return null; }
      ids.push(id);
    }
    row.evidenceIds = ids;
  }
  return review;
}
