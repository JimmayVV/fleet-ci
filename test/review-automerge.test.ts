import { describe, expect, test } from "bun:test";
import { runStep, stepScript } from "./run-step";

const script = await stepScript("review-automerge.yml", "arm", "Ask a human to merge (high)");

const HEAD = "abc1234def5678";
const marker = `<!-- fleet-ci:ready-for-human ${HEAD} -->`;
const bot = "github-actions[bot]";

type Run = { name: string; workflow_id: number; created_at: string; status: string; conclusion: string | null };
const run = (name: string, id: number, minute: string, conclusion: string | null, status = "completed"): Run => ({
  name,
  workflow_id: id,
  created_at: `2026-12-04T22:${minute}:00Z`,
  status,
  conclusion,
});
const runs = (...r: Run[]) => JSON.stringify({ workflow_runs: r });
const comments = (...c: [login: string, body: string][]) =>
  JSON.stringify(c.map(([login, body]) => ({ user: { login }, body })));

const green = runs(run("CI", 1, "00", "success"), run("Review", 2, "01", "success"), run("Risk", 3, "00", "skipped"));

function ask(opts: { runs: string; comments?: string; headNow?: string }) {
  return runStep(script, {
    GH_TOKEN: "x",
    GH_REPO: "o/r",
    PR: "7",
    HEAD,
    NOTIFY: "",
    GITHUB_REPOSITORY_OWNER: "JimmayVV",
    FAKE_RUNS: opts.runs,
    FAKE_COMMENTS: opts.comments ?? "[]",
    FAKE_HEAD_NOW: opts.headNow ?? HEAD,
  });
}

describe("review-automerge: Ask a human to merge (high)", () => {
  test("posts a mention when every run is green and nobody has asked", async () => {
    const r = await ask({ runs: green, comments: comments(["claude[bot]", "VERDICT: clean"]) });
    expect(r.exitCode).toBe(0);
    expect(r.posted).toStartWith("@JimmayVV ready for your merge");
    expect(r.posted).toContain(marker);
    // A verdict line in the ask could arm auto-merge.
    expect(r.posted).not.toContain("VERDICT");
  });

  test("asks once per head commit", async () => {
    const r = await ask({ runs: green, comments: comments([bot, `x\n${marker}`]) });
    expect(r.posted).toBeNull();
    expect(r.stdout).toContain("already asked");
  });

  test("asks again for a new head", async () => {
    const r = await ask({ runs: green, comments: comments([bot, "<!-- fleet-ci:ready-for-human 0000000 -->"]) });
    expect(r.posted).not.toBeNull();
  });

  test("ignores a marker pasted by someone else", async () => {
    const r = await ask({ runs: green, comments: comments(["mallory", marker]) });
    expect(r.posted).not.toBeNull();
  });

  test("stays silent on a red run", async () => {
    const r = await ask({ runs: runs(run("CI", 1, "00", "failure"), run("Review", 2, "01", "success")) });
    expect(r.exitCode).toBe(0);
    expect(r.posted).toBeNull();
    expect(r.stdout).toContain("CI (failure)");
  });

  test("judges each workflow by its newest run", async () => {
    const fixed = await ask({ runs: runs(run("CI", 1, "00", "failure"), run("CI", 1, "05", "success")) });
    expect(fixed.posted).not.toBeNull();
    const broke = await ask({ runs: runs(run("CI", 1, "00", "success"), run("CI", 1, "05", "failure")) });
    expect(broke.posted).toBeNull();
  });

  test("doesn't count a cancelled run as red", async () => {
    const r = await ask({ runs: runs(run("CI", 1, "00", "cancelled"), run("Review", 2, "01", "success")) });
    expect(r.posted).not.toBeNull();
  });

  test("gives up quietly when runs never finish", async () => {
    const r = await ask({ runs: runs(run("CI", 1, "00", null, "in_progress")) });
    expect(r.exitCode).toBe(0);
    expect(r.posted).toBeNull();
    expect(r.stdout).toContain("still going");
  });

  test("leaves a moved head to its own review", async () => {
    const r = await ask({ runs: green, headNow: "fff9999" });
    expect(r.posted).toBeNull();
    expect(r.stdout).toContain("head moved");
  });
});
