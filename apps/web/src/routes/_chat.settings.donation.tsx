import { createFileRoute } from "@tanstack/react-router";
import { DonationSettingsPanel } from "../components/donation/DonationSettingsPanel";

export const Route = createFileRoute("/_chat/settings/donation")({
  component: DonationSettingsPanel,
});
