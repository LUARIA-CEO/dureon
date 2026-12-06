// @effect-diagnostics nodeBuiltinImport:off -- this engine is plain TypeScript with no Effect dependency.
// @effect-diagnostics globalDate:off -- this engine is plain TypeScript with no Effect dependency.
// 전송 대기 큐.
// 정제가 끝난 레코드를 기기의 파일에 일정 시간 두었다가 전송 대상으로 넘긴다.
// 그사이 사용자는 건별로 확인하고 지울 수 있다.

import * as NodeCrypto from "node:crypto";
import { readJsonFile, writeJsonFile } from "./jsonFile.ts";
import type { OutboundRecord, QueueItem } from "./types.ts";

export const DEFAULT_HOLD_MS = 24 * 60 * 60 * 1000;
/** 보낼 곳이 없는 채로 쌓이기만 하는 것을 막는다. 넘으면 오래된 것부터 버린다. */
export const MAX_QUEUE_ITEMS = 2000;

export class OutboundQueue {
  private readonly path: string;
  private readonly holdMs: number;

  constructor(path: string, holdMs: number = DEFAULT_HOLD_MS) {
    this.path = path;
    this.holdMs = holdMs;
  }

  private read(): QueueItem[] {
    const stored = readJsonFile(this.path);
    return Array.isArray(stored) ? (stored as QueueItem[]) : [];
  }

  private write(items: QueueItem[]): void {
    writeJsonFile(this.path, items);
  }

  /** 레코드를 대기 큐에 넣는다. threadId와 messageId는 기기 안에서만 쓰고 보내지 않는다. */
  enqueue(
    record: OutboundRecord,
    now: Date = new Date(),
    threadId?: string,
    messageId?: string,
  ): QueueItem {
    const item: QueueItem = {
      id: NodeCrypto.randomUUID(),
      heldUntil: new Date(now.getTime() + this.holdMs).toISOString(),
      ...(threadId === undefined ? {} : { threadId }),
      ...(messageId === undefined ? {} : { messageId }),
      record,
    };
    const items = this.read();
    items.push(item);
    this.write(items.slice(-MAX_QUEUE_ITEMS));
    return item;
  }

  /** 대기 중인 항목 전체. 사용자가 확인하는 화면에 쓰인다. */
  list(): QueueItem[] {
    return this.read();
  }

  /** 항목 하나를 지운다. 지웠으면 true. */
  remove(id: string): boolean {
    return this.removeWhere((it) => it.id === id) > 0;
  }

  /** 조건에 맞는 항목을 모두 지우고 지운 수를 돌려준다. */
  removeWhere(match: (item: QueueItem) => boolean): number {
    const items = this.read();
    const next = items.filter((it) => !match(it));
    if (next.length !== items.length) this.write(next);
    return items.length - next.length;
  }

  /** 대기 시간이 지나 전송 대상이 된 항목. */
  due(now: Date = new Date()): QueueItem[] {
    return this.read().filter((it) => new Date(it.heldUntil).getTime() <= now.getTime());
  }
}
