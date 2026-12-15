import type {
  DonationContext,
  DonationDifficulty,
  DonationOutcome,
  DonationProfile,
  DonationQueueEntry,
  DonationRecordSummary,
} from "@t3tools/contracts";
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
  annotation: msg({
    context: "kind of donated record: marks the person added to one of their items",
  })`Mark`,
};

export const DONATION_REQUEST_LABELS: Readonly<Record<DonationContext["request"], string | Msg>> = {
  explain: msg({ context: "what kind of request a donated message is" })`asks to explain`,
  write: msg({ context: "what kind of request a donated message is" })`asks to write`,
  fix: msg({ context: "what kind of request a donated message is" })`asks to change`,
  confirm: msg({ context: "what kind of request a donated message is" })`asks to confirm`,
  correct: msg({ context: "what kind of request a donated message is" })`corrects the AI`,
  approve: msg({ context: "what kind of request a donated message is" })`says yes`,
  reject: msg({ context: "what kind of request a donated message is" })`says no`,
  other: msg({ context: "what kind of request a donated message is" })`other request`,
};

export const DONATION_LENGTH_LABELS: Readonly<Record<DonationContext["length"], string | Msg>> = {
  xs: msg({ context: "how long a donated message is" })`very short`,
  s: msg({ context: "how long a donated message is" })`short`,
  m: msg({ context: "how long a donated message is" })`medium`,
  l: msg({ context: "how long a donated message is" })`long`,
  xl: msg({ context: "how long a donated message is" })`very long`,
};

export const DONATION_GAP_LABELS: Readonly<Record<DonationContext["gap"], string | Msg>> = {
  first: msg({ context: "time since the previous donated message" })`first message`,
  under1m: msg({ context: "time since the previous donated message" })`within a minute`,
  under10m: msg({ context: "time since the previous donated message" })`within 10 minutes`,
  under1h: msg({ context: "time since the previous donated message" })`within an hour`,
  over1h: msg({ context: "time since the previous donated message" })`after more than an hour`,
};

export const DONATION_SCRIPT_LABELS: Readonly<Record<DonationContext["script"], string | Msg>> = {
  hangul: msg({ context: "which writing a donated message is mostly in" })`Korean`,
  latin: msg({ context: "which writing a donated message is mostly in" })`English letters`,
  mixed: msg({ context: "which writing a donated message is mostly in" })`Korean and English`,
  other: msg({ context: "which writing a donated message is mostly in" })`other writing`,
};

export const DONATION_OUTCOME_LABELS: Readonly<Record<DonationOutcome, string | Msg>> = {
  solved: msg({ context: "how the exchange turned out, picked by the person" })`Solved`,
  partly: msg({ context: "how the exchange turned out, picked by the person" })`Partly solved`,
  unsolved: msg({ context: "how the exchange turned out, picked by the person" })`Not solved`,
};

export const DONATION_DIFFICULTY_LABELS: Readonly<Record<DonationDifficulty, string | Msg>> = {
  easy: msg({ context: "how hard the request was, picked by the person" })`Easy`,
  normal: msg({ context: "how hard the request was, picked by the person" })`Average`,
  hard: msg({ context: "how hard the request was, picked by the person" })`Hard`,
};

export const DONATION_OCCUPATION_LABELS: Readonly<
  Record<NonNullable<DonationProfile["occupation"]>, string | Msg>
> = {
  developer: msg({ context: "occupation a donor can pick" })`Developer`,
  designer: msg({ context: "occupation a donor can pick" })`Designer`,
  planner: msg({ context: "occupation a donor can pick" })`Planner or manager`,
  researcher: msg({ context: "occupation a donor can pick" })`Researcher`,
  educator: msg({ context: "occupation a donor can pick" })`Teacher`,
  student: msg({ context: "occupation a donor can pick" })`Student`,
  office: msg({ context: "occupation a donor can pick" })`Office worker`,
  medical: msg({ context: "occupation a donor can pick" })`Medical worker`,
  legal: msg({ context: "occupation a donor can pick" })`Legal worker`,
  creator: msg({ context: "occupation a donor can pick" })`Writer or creator`,
  other: msg({ context: "occupation a donor can pick" })`Other`,
};

export const DONATION_FIELD_LABELS: Readonly<
  Record<NonNullable<DonationProfile["field"]>, string | Msg>
> = {
  software: msg({ context: "field of work a donor can pick" })`Software`,
  data: msg({ context: "field of work a donor can pick" })`Data and AI`,
  science: msg({ context: "field of work a donor can pick" })`Science`,
  engineering: msg({ context: "field of work a donor can pick" })`Engineering`,
  business: msg({ context: "field of work a donor can pick" })`Business`,
  finance: msg({ context: "field of work a donor can pick" })`Finance`,
  health: msg({ context: "field of work a donor can pick" })`Health care`,
  law: msg({ context: "field of work a donor can pick" })`Law`,
  education: msg({ context: "field of work a donor can pick" })`Education`,
  arts: msg({ context: "field of work a donor can pick" })`Arts and media`,
  public: msg({ context: "field of work a donor can pick" })`Public service`,
  other: msg({ context: "field of work a donor can pick" })`Other`,
};

export const DONATION_EXPERIENCE_LABELS: Readonly<
  Record<NonNullable<DonationProfile["experience"]>, string | Msg>
> = {
  under1y: msg({ context: "years of experience a donor can pick" })`Under 1 year`,
  "1to3y": msg({ context: "years of experience a donor can pick" })`1 to 3 years`,
  "3to10y": msg({ context: "years of experience a donor can pick" })`3 to 10 years`,
  over10y: msg({ context: "years of experience a donor can pick" })`Over 10 years`,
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
