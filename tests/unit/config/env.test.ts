import { describe, expect, it } from "vitest";
import { loadEnv } from "../../../src/config/env";

describe("loadEnv", () => {
  it("applies defaults", () => {
    expect(loadEnv({})).toEqual({ NODE_ENV: "development", PORT: 8000, LOG_LEVEL: "info" });
  });

  it("rejects invalid values with a readable error", () => {
    expect(() => loadEnv({ PORT: "not-a-number" })).toThrow(/PORT/);
  });
});
