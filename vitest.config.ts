import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Until the first tests land.
    passWithNoTests: true,
  },
});
