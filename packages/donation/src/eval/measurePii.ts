// @effect-diagnostics nodeBuiltinImport:off -- this engine is plain TypeScript with no Effect dependency.
// @effect-diagnostics globalConsole:off -- a command-line tool prints its report.
// 가리기 측정. 정답 표시가 붙은 문장 묶음으로 유형별 재현율과 잘못 가린 수를 잰다.
//
//   node src/eval/measurePii.ts [묶음.jsonl] [--show]
//
// 묶음 파일은 한 줄에 {"id": "...", "text": "..."} 하나이고, text 안의 개인정보를
// ⟦유형|원문⟧으로 표시한다. 유형 이름은 PiiRemovalInfo의 키와 같다. 표시가 없는 줄은
// 개인정보가 없는 문장이다. 기본 묶음은 합성 문장이라 실제 입력의 정확도를 뜻하지 않는다.

import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { findPii, type PiiKey, type PiiMatch } from "../pipeline/pii.ts";

const KEYS: PiiKey[] = [
  "rrn",
  "phone",
  "email",
  "card",
  "account",
  "otherId",
  "secret",
  "url",
  "ip",
  "address",
  "path",
  "name",
  "company",
  "plate",
  "birthDate",
];

interface Gold {
  start: number;
  end: number;
  key: PiiKey;
  value: string;
}

export interface Case {
  id: string;
  text: string;
  gold: Gold[];
}

/** ⟦유형|원문⟧ 표시를 벗겨 원문과 정답 구간을 만든다. */
export function parseCase(id: string, marked: string): Case {
  const gold: Gold[] = [];
  let text = "";
  const re = /⟦([A-Za-z]+)\|([^⟧]*)⟧/g;
  let cursor = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(marked))) {
    const key = m[1] as PiiKey;
    if (!KEYS.includes(key)) throw new Error(`${id}: 모르는 유형 ${m[1]}`);
    text += marked.slice(cursor, m.index);
    gold.push({ start: text.length, end: text.length + m[2]!.length, key, value: m[2]! });
    text += m[2];
    cursor = m.index + m[0].length;
  }
  text += marked.slice(cursor);
  if (/[⟦⟧]/.test(text)) throw new Error(`${id}: 짝이 맞지 않는 표시`);
  return { id, text, gold };
}

/** 정답 구간의 공백 아닌 글자가 모두 가려졌는지. */
function covered(text: string, gold: Gold, found: PiiMatch[]): "full" | "partial" | "none" {
  let total = 0;
  let hidden = 0;
  for (let i = gold.start; i < gold.end; i++) {
    if (/\s/.test(text[i]!)) continue;
    total++;
    if (found.some((f) => f.start <= i && i < f.end)) hidden++;
  }
  if (total === 0 || hidden === total) return "full";
  return hidden === 0 ? "none" : "partial";
}

export interface Report {
  cases: number;
  negativeCases: number;
  byKey: Record<string, { gold: number; full: number; partial: number; sameKind: number }>;
  falsePositives: Array<{ id: string; key: PiiKey; text: string }>;
  misses: Array<{ id: string; key: PiiKey; value: string; result: "partial" | "none" }>;
  maskedSpans: number;
  maskedOnGold: number;
}

export function measure(cases: Case[]): Report {
  const byKey: Report["byKey"] = {};
  for (const key of KEYS) byKey[key] = { gold: 0, full: 0, partial: 0, sameKind: 0 };
  const report: Report = {
    cases: cases.length,
    negativeCases: cases.filter((c) => c.gold.length === 0).length,
    byKey,
    falsePositives: [],
    misses: [],
    maskedSpans: 0,
    maskedOnGold: 0,
  };
  for (const c of cases) {
    const found = findPii(c.text);
    report.maskedSpans += found.length;
    for (const f of found) {
      const onGold = c.gold.some((g) => f.start < g.end && g.start < f.end);
      if (onGold) report.maskedOnGold++;
      else report.falsePositives.push({ id: c.id, key: f.key, text: c.text.slice(f.start, f.end) });
    }
    for (const g of c.gold) {
      const row = byKey[g.key]!;
      row.gold++;
      const result = covered(c.text, g, found);
      if (result === "full") row.full++;
      else {
        if (result === "partial") row.partial++;
        report.misses.push({ id: c.id, key: g.key, value: g.value, result });
      }
      if (found.some((f) => f.key === g.key && f.start < g.end && g.start < f.end)) row.sameKind++;
    }
  }
  return report;
}

export function readCases(file: string): Case[] {
  return NodeFS.readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line, index) => {
      const row = JSON.parse(line) as { id?: string; text?: string };
      if (typeof row.text !== "string") throw new Error(`${index + 1}번째 줄에 text가 없다`);
      return parseCase(row.id ?? String(index + 1), row.text);
    });
}

const pct = (a: number, b: number) => (b === 0 ? "-" : `${((a / b) * 100).toFixed(1)}%`);

export function formatReport(report: Report, show: boolean): string {
  const lines = [
    `문장 ${report.cases}개 (개인정보 없는 문장 ${report.negativeCases}개)`,
    "",
    "유형        정답  다 가림  일부만  재현율   같은 유형으로",
  ];
  let gold = 0;
  let full = 0;
  for (const key of KEYS) {
    const r = report.byKey[key]!;
    if (r.gold === 0) continue;
    gold += r.gold;
    full += r.full;
    lines.push(
      `${key.padEnd(10)} ${String(r.gold).padStart(5)} ${String(r.full).padStart(8)} ${String(r.partial).padStart(7)}  ${pct(r.full, r.gold).padStart(6)}   ${pct(r.sameKind, r.gold).padStart(6)}`,
    );
  }
  lines.push(
    `${"전체".padEnd(9)} ${String(gold).padStart(5)} ${String(full).padStart(8)}          ${pct(full, gold).padStart(6)}`,
  );
  lines.push("");
  lines.push(
    `가린 구간 ${report.maskedSpans}개 중 정답과 겹친 것 ${report.maskedOnGold}개 (정밀도 ${pct(report.maskedOnGold, report.maskedSpans)}), 잘못 가린 것 ${report.falsePositives.length}개`,
  );
  if (show) {
    lines.push("", "놓친 것:");
    for (const m of report.misses)
      lines.push(`  ${m.id} ${m.key} ${m.result === "partial" ? "(일부)" : ""} ${m.value}`);
    lines.push("", "잘못 가린 것:");
    for (const f of report.falsePositives) lines.push(`  ${f.id} ${f.key} ${f.text}`);
  }
  return lines.join("\n");
}

if (process.argv[1] === NodeURL.fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const file =
    args.find((a) => !a.startsWith("--")) ??
    NodePath.join(
      NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
      "pii-cases.synthetic.jsonl",
    );
  console.log(formatReport(measure(readCases(file)), args.includes("--show")));
}
