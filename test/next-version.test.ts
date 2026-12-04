import { describe, expect, test } from "bun:test";
import { nextVersion } from "../release/next-version";

describe("nextVersion", () => {
  test("the first release starts from the floating major tag", () => {
    expect(nextVersion(["v1", "v2"], ["release:minor"])).toEqual({ version: "v2.1.0", major: "v2", prev: "v2" });
    expect(nextVersion(["v1", "v2"], [])).toEqual({ version: "v2.0.1", major: "v2", prev: "v2" });
  });

  test("bumps the patch by default and the minor on release:minor", () => {
    const tags = ["v1", "v2", "v2.0.1", "v2.1.0"];
    expect(nextVersion(tags, ["dependencies"])).toEqual({ version: "v2.1.1", major: "v2", prev: "v2.1.0" });
    expect(nextVersion(tags, ["release:minor"])).toEqual({ version: "v2.2.0", major: "v2", prev: "v2.1.0" });
  });

  test("compares versions as numbers, not strings", () => {
    expect(nextVersion(["v2", "v2.9.0", "v2.10.0"], [])).toMatchObject({ version: "v2.10.1", prev: "v2.10.0" });
  });

  test("follows the newest major's releases", () => {
    expect(nextVersion(["v2", "v2.4.0", "v3", "v3.0.0"], [])).toEqual({ version: "v3.0.1", major: "v3", prev: "v3.0.0" });
  });

  test("ignores tags that aren't versions", () => {
    expect(nextVersion(["v2", "v2.1.0-rc1", "latest", "v2.1"], [])).toMatchObject({ version: "v2.0.1" });
  });

  test("refuses release:major", () => {
    expect(nextVersion(["v2", "v2.1.0"], ["release:major"])).toEqual({
      skip: expect.stringContaining("v3 by hand"),
    });
  });

  test("refuses when there is nothing to release from", () => {
    expect(nextVersion(["latest"], [])).toEqual({ skip: expect.stringContaining("no v<major>") });
  });
});
