// Scheduled function: runs every day at 17:30 UTC = 6:30 PM Nigerian time (production deploys only).
import { setup, runReminders } from "./api.mjs";

export default async () => {
  await setup();
  console.log("reminders", await runReminders());
};
export const config = { schedule: "30 17 * * *" };
