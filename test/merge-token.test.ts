import { describe, expect, test } from "bun:test";
import { runStep } from "./run-step";

const root = `${import.meta.dir}/..`;

type Step = { id?: string; name?: string; if?: string; uses?: string; run?: string; env?: Record<string, string>; with?: Record<string, string> };
type Workflow = {
  on: { workflow_call: { secrets?: Record<string, { required?: boolean }> } };
  jobs: Record<string, { steps: Step[] }>;
};

const action = Bun.YAML.parse(await Bun.file(`${root}/.github/actions/merge-token/action.yml`).text()) as {
  runs: { steps: Step[] };
};
const pick = action.runs.steps.find((s) => s.id === "pick")?.run ?? "";

async function picked(appToken: string) {
  const out = (await Bun.$`mktemp`.text()).trim();
  const r = await runStep(pick, { APP_TOKEN: appToken, FALLBACK: "ghs_fallback", GITHUB_OUTPUT: out });
  const output = await Bun.file(out).text();
  await Bun.$`rm -f ${out}`.quiet();
  return { ...r, output };
}

describe("merge-token: pick", () => {
  test("uses the App's token when there is one", async () => {
    const r = await picked("ghs_app");
    expect(r.exitCode).toBe(0);
    expect(r.output).toBe("token=ghs_app\n");
    expect(r.stdout).not.toContain("::warning");
  });

  test("falls back to GITHUB_TOKEN with a warning when the App isn't set up", async () => {
    const r = await picked("");
    expect(r.exitCode).toBe(0);
    expect(r.output).toBe("token=ghs_fallback\n");
    expect(r.stdout).toContain("::warning title=Merging as github-actions::");
  });
});

describe("merge-token: the App's token", () => {
  test("asks for what the merge needs, issues included", () => {
    const app = action.runs.steps.find((s) => s.id === "app")?.with ?? {};
    const asked = Object.fromEntries(Object.entries(app).filter(([key]) => key.startsWith("permission-")));
    // GitHub closes a PR's "Closes #N" issues as the merger: without issues: write
    // an App merge leaves them open (cancun2026 #93).
    expect(asked).toEqual({
      "permission-contents": "write",
      "permission-pull-requests": "write",
      "permission-workflows": "write",
      "permission-issues": "write",
    });
  });
});

// Every step that arms auto-merge must arm it with the merge token: one left on
// github.token merges as github-actions[bot], which starts no push run.
const workflows = ["risk.yml", "review-automerge.yml", "dependabot-automerge.yml"];

describe("auto-merge arms with the merge token", () => {
  for (const file of workflows) {
    test(file, async () => {
      const wf = Bun.YAML.parse(await Bun.file(`${root}/.github/workflows/${file}`).text()) as Workflow;
      const secrets = wf.on.workflow_call.secrets ?? {};
      // Optional, so a caller without the App keeps working (a minor release, not a major).
      expect(secrets.MERGE_APP_CLIENT_ID?.required).toBe(false);
      expect(secrets.MERGE_APP_PRIVATE_KEY?.required).toBe(false);

      const arming = Object.values(wf.jobs).flatMap((job) =>
        job.steps.flatMap((step, index) => (step.run?.includes("gh pr merge --auto") ? [{ step, steps: job.steps, index }] : [])),
      );
      expect(arming.length).toBeGreaterThan(0);
      for (const { step, steps, index } of arming) {
        expect(step.env?.GH_TOKEN).toBe("${{ steps.merge-token.outputs.token }}");
        const token = steps.slice(0, index).find((s) => s.id === "merge-token");
        expect(token?.uses).toBe("JimmayVV/fleet-ci/.github/actions/merge-token@v2");
        // Same condition, so the token exists whenever the arming step runs.
        expect(token?.if).toBe(step.if);
        expect(token?.with).toEqual({
          "client-id": "${{ secrets.MERGE_APP_CLIENT_ID }}",
          "private-key": "${{ secrets.MERGE_APP_PRIVATE_KEY }}",
        });
      }
    });
  }
});
