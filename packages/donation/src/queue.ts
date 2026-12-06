// @effect-diagnostics nodeBuiltinImport:off -- this engine is plain TypeScript with no Effect dependency.
// @effect-diagnostics globalDate:off -- this engine is plain TypeScript with no Effect dependency.
// 전송 대기 큐.
// 정제가 끝난 레코드를 기기의 파일에 일정 시간 두었다가 전송 대상으로 넘긴다.
// 그사이 사용자는 건별로 확인하고 지울 수 있다. 이 뼈대에는 전송 기능이 없다.

import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { OutboundRecord, QueueItem } from "./types.ts";

export const DEFAULT_HOLD_MS = 24 * 60 * 60 * 1000;

export class OutboundQueue {
  private readonly path: string;
  private readonly holdMs: number;

  constructor(path: string, holdMs: number = DEFAULT_HOLD_MS) {
    this.path = path;
    this.holdMs = holdMs;
  }

  private read(): QueueItem[] {
    if (!NodeFS.existsSync(this.path)) return [];
    return JSON.parse(NodeFS.readFileSync(this.path, "utf8")) as QueueItem[];
  }

  private write(items: QueueItem[]): void {
    NodeFS.mkdirSync(NodePath.dirname(this.path), { recursive: true });
    NodeFS.writeFileSync(this.path, JSON.stringify(items, null, 2), "utf8");
  }

  /** 레코드를 대기 큐에 넣는다. */
  enqueue(record: OutboundRecord, now: Date = new Date()): QueueItem {
    const item: QueueItem = {
      id: NodeCrypto.randomUUID(),
      heldUntil: new Date(now.getTime() + this.holdMs).toISOString(),
      record,
    };
    const items = this.read();
    items.push(item);
    this.write(items);
    return item;
  }

  /** 대기 중인 항목 전체. 사용자가 확인하는 화면에 쓰인다. */
  list(): QueueItem[] {
    return this.read();
  }

  /** 항목 하나를 지운다. 지웠으면 true. */
  remove(id: string): boolean {
    const items = this.read();
    const next = items.filter((it) => it.id !== id);
    if (next.length === items.length) return false;
    this.write(next);
    return true;
  }

  /** 한 세션의 항목을 모두 지운다. 기부를 끄면서 대기분도 거둘 때 쓴다. */
  removeSession(sessionId: string): number {
    const items = this.read();
    const next = items.filter((it) => it.record.sessionId !== sessionId);
    this.write(next);
    return items.length - next.length;
  }

  /** 대기 시간이 지나 전송 대상이 된 항목. */
  due(now: Date = new Date()): QueueItem[] {
    return this.read().filter((it) => new Date(it.heldUntil).getTime() <= now.getTime());
  }
}
