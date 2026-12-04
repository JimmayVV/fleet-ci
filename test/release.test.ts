import { describe, expect, test } from "bun:test";
import { runStep, stepScript } from "./run-step";

const script = await stepScript("release.yml", "release", "Release and move the major tag");

const SHA = "1111111aaaaaaa";
const refs = (...tags: string[]) => tags.map((t) => ({ ref: `refs/tags/${t}` }));

function release(api: Record<string, unknown>) {
  return runStep(script, {
    GH_TOKEN: "x",
    GH_REPO: "o/fleet-ci",
    SHA,
    BRANCH: "main",
    FAKE_API: JSON.stringify(api),
  });
}

const EARLIER = "0000000eeeeeee";

// One PR (#22) merged as SHA since the last release (`since`).
const merged = (labels: string[], tags = refs("v1", "v2"), since = "v2"): Record<string, unknown> => ({
  "commits/main": { sha: SHA },
  [`compare/${since}...${SHA}`]: { commits: [{ sha: SHA }] },
  [`commits/${SHA}/pulls`]: [{ number: 22 }],
  "issues/22/labels": labels.map((name) => ({ name })),
  "git/matching-refs/tags/v": tags,
  "git/ref/tags/v2": { ref: "refs/tags/v2" },
});

// Two PRs since the last release: #21 (EARLIER, whose own run released nothing
// because it was no longer the head) and #22 (SHA).
const mergedTwo = (earlier: string[], latest: string[]): Record<string, unknown> => ({
  ...merged(latest),
  [`compare/v2...${SHA}`]: { commits: [{ sha: EARLIER }, { sha: SHA }] },
  [`commits/${EARLIER}/pulls`]: [{ number: 21 }],
  "issues/21/labels": earlier.map((name) => ({ name })),
});

describe("release.yml: Release and move the major tag", () => {
  test("cuts the release from the merged PR's label, then moves the major tag", async () => {
    const r = await release(merged(["release:minor"]));
    expect(r.exitCode).toBe(0);
    const create = r.calls.find((c) => c.startsWith("release create"));
    expect(create).toBe(`release create v2.1.0 --target ${SHA} --title v2.1.0 --generate-notes --notes-start-tag v2`);
    expect(r.calls).toContain(`api -X PATCH repos/o/fleet-ci/git/refs/tags/v2 -f sha=${SHA} -F force=true`);
    // The tag moves only after the release exists.
    expect(r.calls.findIndex((c) => c.includes("PATCH"))).toBeGreaterThan(r.calls.indexOf(create ?? ""));
  });

  test("a patch release by default, with notes from the last release", async () => {
    const r = await release(merged(["dependencies"], refs("v1", "v2", "v2.1.0"), "v2.1.0"));
    expect(r.calls).toContain(`release create v2.1.1 --target ${SHA} --title v2.1.1 --generate-notes --notes-start-tag v2.1.0`);
  });

  test("a minor label on an earlier PR since the last release still makes it a minor", async () => {
    // #22 then #8 merged 14 seconds apart on 2026-12-04: #22's run saw it was no
    // longer the head and released nothing, and #8's run cut a patch.
    const r = await release(mergedTwo(["release:minor"], ["dependencies"]));
    expect(r.exitCode).toBe(0);
    expect(r.calls.some((c) => c.startsWith("release create v2.1.0 "))).toBe(true);
    expect(r.stdout).toContain("PRs: #21 #22");
  });

  test("a major label on an earlier PR since the last release still refuses", async () => {
    const r = await release(mergedTwo(["release:major"], []));
    expect(r.stdout).toContain("::warning title=No release::");
    expect(r.calls.some((c) => c.startsWith("release create") || c.includes("-X"))).toBe(false);
  });

  test("an API error stops the release instead of guessing a patch", async () => {
    const api = merged(["release:minor"]);
    delete api[`compare/v2...${SHA}`];
    const r = await release(api);
    expect(r.exitCode).not.toBe(0);
    expect(r.calls.some((c) => c.startsWith("release create") || c.includes("-X"))).toBe(false);
  });

  test("creates the major tag when it doesn't exist yet", async () => {
    const api = merged([], refs("v3.0.0"), "v3.0.0");
    delete api["git/ref/tags/v2"];
    const r = await release(api);
    expect(r.exitCode).toBe(0);
    expect(r.calls).toContain(`api -X POST repos/o/fleet-ci/git/refs -f ref=refs/tags/v3 -f sha=${SHA}`);
  });

  test("a commit with no PR still gets a patch release", async () => {
    const r = await release({ ...merged([]), [`commits/${SHA}/pulls`]: [] });
    expect(r.exitCode).toBe(0);
    expect(r.calls.some((c) => c.startsWith("release create v2.0.1"))).toBe(true);
    expect(r.calls.some((c) => c.includes("/labels"))).toBe(false);
    expect(r.stdout).toContain("PRs: none");
  });

  test("never moves the tag backwards for a commit that is no longer the head", async () => {
    const r = await release({ ...merged(["release:minor"]), "commits/main": { sha: "2222222bbbbbbb" } });
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("no longer the head");
    expect(r.calls.some((c) => c.startsWith("release create") || c.includes("-X"))).toBe(false);
  });

  test("refuses release:major and changes nothing", async () => {
    const r = await release(merged(["release:major"]));
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("::warning title=No release::");
    expect(r.calls.some((c) => c.startsWith("release create") || c.includes("-X"))).toBe(false);
  });
});
