import * as os from "os";
import * as path from "path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Runs recorded by the tests must not land in the developer's own list
    // of known repositories.
    env: {
      XDG_STATE_HOME: path.join(os.tmpdir(), `trackhound-test-state-${process.pid}`),
      XDG_DATA_HOME: path.join(os.tmpdir(), `trackhound-test-data-${process.pid}`),
      XDG_CONFIG_HOME: path.join(os.tmpdir(), `trackhound-test-config-${process.pid}`),
    },
  },
});
