import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";
const crons = cronJobs();
crons.interval("expire telemetry", { minutes: 5 }, internal.events.prune, {});
export default crons;
