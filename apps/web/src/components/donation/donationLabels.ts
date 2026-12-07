import type { DonationQueueEntry, DonationRecordSummary } from "@t3tools/contracts";
import { msg, type Msg } from "gt-react";

/** Whether the server would send this item now. Matches `OutboundQueue.due`. */
export const isDonationItemDue = (entry: DonationQueueEntry, nowMs: number) =>
  Date.parse(entry.heldUntil) <= nowMs && (entry.sensitive.length === 0 || entry.approved);

export const DONATION_RECORD_TYPE_LABELS: Readonly<
  Record<DonationRecordSummary["recordType"], string | Msg>
> = {
  instruction: msg({
    context: "kind of donated record: an instruction the person typed to the agent",
  })`Instruction`,
  corrective_turn: msg({
    context: "kind of donated record: a turn in which the person corrects the agent",
  })`Corrective turn`,
  edit_op: msg({
    context: "kind of donated record: an edit the person made to a text",
  })`Edit operation`,
  preference: msg({
    context: "kind of donated record: which option the person preferred",
  })`Preference`,
};

export const DONATION_USAGE_LABELS: Readonly<
  Record<DonationRecordSummary["usageTag"], string | Msg>
> = {
  train: msg({
    context: "what a donated record may be used for: training and evaluating models",
  })`Training`,
  eval_only: msg({
    context: "what a donated record may be used for: evaluating models only",
  })`Evaluation`,
};

export const DONATION_SENSITIVE_LABELS: Readonly<
  Record<DonationQueueEntry["sensitive"][number], string | Msg>
> = {
  health: msg({ context: "sensitive topic a donated item may touch" })`Health`,
  sexuality: msg({ context: "sensitive topic a donated item may touch" })`Sex life`,
  belief: msg({ context: "sensitive topic a donated item may touch" })`Beliefs`,
  politics: msg({ context: "sensitive topic a donated item may touch" })`Politics`,
  crime: msg({ context: "sensitive topic a donated item may touch" })`Crime`,
  biometric: msg({ context: "sensitive topic a donated item may touch" })`Genetics or biometrics`,
  ethnicity: msg({ context: "sensitive topic a donated item may touch" })`Ethnicity`,
};

/** 수집 정책의 사업자 키를 화면에 보일 이름으로 바꾼다. 모르는 키는 그대로 둔다. */
const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  xai: "xAI",
  microsoft: "Microsoft",
};

export const donationProviderName = (provider: string) => PROVIDER_NAMES[provider] ?? provider;
