import type { DonationRecordSummary } from "@t3tools/contracts";
import { msg, type Msg } from "gt-react";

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
