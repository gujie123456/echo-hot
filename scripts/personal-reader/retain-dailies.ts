// run.py holds the refresh lock while it saves the local editions from the checked batch.
import { retainLocalEditions } from "../../modules/local-reader/reports.ts";
const dir = process.argv[2];
if (!dir) throw new Error("Missing local subscriptions directory");
await retainLocalEditions(dir);
