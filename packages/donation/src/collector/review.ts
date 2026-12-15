// 수집 서버의 검수. 기기에서 한 번 거른 레코드를 받을 때와 데이터셋 버전에 넣기 전에 다시 본다.
// 기기의 규칙이 낡았거나 누가 기기 쪽 처리를 건너뛰고 보내도, 서버에 남는 글은 이 검수를 지난 것이다.

import { MAX_INPUT_CHARS } from "../pipeline/index.ts";
import { removePii } from "../pipeline/pii.ts";
import type { AnnotationContent } from "../types.ts";

export interface ReviewBody {
  content?: string | undefined;
  editOp?: unknown;
  preference?: unknown;
  /** 답변을 내보내도 되는 서비스의 답변이나 서버가 만든 파생 글. 사람이 쓴 칸과 따로 둔다 */
  modelText?: string | undefined;
  /** 목록에서 고른 값뿐이라 가릴 글이 없다 */
  annotation?: AnnotationContent | undefined;
}

export type Review =
  /** refined는 서버가 더 가린 것이 있다는 뜻이다. body는 가린 뒤의 내용이다 */
  { ok: true; refined: boolean; body: ReviewBody } | { ok: false; reason: string };

const MASK_TOKEN = /\[[^\]\s[]{1,12}\]/g;
/** 가림 표시를 빼고도 글자나 숫자가 남는가. */
const hasText = (text: string) => /[\p{L}\p{N}]/u.test(text.replace(MASK_TOKEN, ""));

/** 글 하나를 다시 가린다. 가릴 것이 없으면 받은 글 그대로다. */
function refine(text: string): { text: string; refined: boolean } {
  const cleaned = removePii(text).text;
  return { text: cleaned, refined: cleaned !== text };
}

const textField = (value: unknown, key: string): string | undefined => {
  const field = (value as Record<string, unknown> | null | undefined)?.[key];
  return typeof field === "string" ? field : undefined;
};

/**
 * 레코드의 내용을 검수한다. 사람이 쓴 글이 실리는 칸(지시, 수정 연산의 새 글, 선택 이유)마다
 * 개인정보 가리기를 한 번 더 하고, 가린 뒤 남은 글이 없으면 받지 않는다.
 */
export function reviewBody(body: ReviewBody): Review {
  const newText = textField(body.editOp, "newText");
  const reason = textField(body.preference, "reason");
  for (const text of [body.content, newText, reason, body.modelText]) {
    if (text !== undefined && text.length > MAX_INPUT_CHARS) {
      return { ok: false, reason: "글이 너무 길다" };
    }
  }
  let refined = false;
  const next: ReviewBody = { ...body };
  if (body.content !== undefined) {
    const r = refine(body.content);
    if (!hasText(r.text)) return { ok: false, reason: "가린 뒤 남은 글이 없다" };
    next.content = r.text;
    refined ||= r.refined;
  }
  if (newText !== undefined) {
    const r = refine(newText);
    // 쉼표 하나를 넣는 수정도 수정이다. 가림 표시만 남은 것만 받지 않는다.
    if (r.text !== r.text.replace(MASK_TOKEN, "") && !hasText(r.text)) {
      return { ok: false, reason: "가린 뒤 남은 글이 없다" };
    }
    next.editOp = { ...(body.editOp as object), newText: r.text };
    refined ||= r.refined;
  }
  if (reason !== undefined) {
    const r = refine(reason);
    next.preference = { ...(body.preference as object), reason: r.text };
    refined ||= r.refined;
  }
  if (body.modelText !== undefined) {
    // 답변이 사용자가 넣은 개인정보를 되풀이할 수 있다. 가린 뒤 비어도 사람이 쓴 글은 남긴다.
    const r = refine(body.modelText);
    next.modelText = r.text;
    refined ||= r.refined;
  }
  return { ok: true, refined, body: next };
}
