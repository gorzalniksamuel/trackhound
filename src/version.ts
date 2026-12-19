/**
 * Package version, read from package.json so it cannot drift.
 */

import { createRequire } from "module";

const require = createRequire(import.meta.url);

export const VERSION: string = (require("../package.json") as { version: string }).version;
