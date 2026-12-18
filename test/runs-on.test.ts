// The `runs-on` input of the workflows a caller can move onto its own runners, and the
// runner-tools check that keeps a self-hosted runner's missing command from failing a
// step halfway.
import { describe, expect, test } from "bun:test";
import { runStep } from "./run-step";

const root = `${import.meta.dir}/..`;

type Step = { name?: string; if?: string; uses?: string; run?: string; with?: Record<string, string> };
type Job = { "runs-on": unknown; steps: Step[] };
type Workflow = {
  on: { workflow_call: { inputs: Record<string, { type: string; default: unknown }> } };
  jobs: Record<string, Job>;
};

const WORKFLOWS = ["claude-review.yml", "review-automerge.yml", "risk.yml", "dependabot-automerge.yml"];
const CHECK = "JimmayVV/fleet-ci/.github/actions/runner-tools@v2";

async function workflow(file: string): Promise<Workflow> {
  return Bun.YAML.parse(await Bun.file(`${root}/.github/workflows/${file}`).text()) as Workflow;
}

/** Commands a job's own run steps call that GitHub's image has and a bare runner may not. */
function commandsUsed(job: Job): string[] {
  const scripts = job.steps.map((s) => s.run ?? "").join("\n");
  // Not `--jq`: that is gh's own filter, not the jq binary.
  const found = [...scripts.matchAll(/(?<![-\w])(gh|jq|python3|curl)\b/g)].map((m) => m[1] ?? "");
  return [...new Set(found)].sort();
}

describe.each(WORKFLOWS)("%s", (file) => {
  test("takes runs-on as JSON, defaulting to ubuntu-latest", async () => {
    const input = (await workflow(file)).on.workflow_call.inputs["runs-on"];
    expect(input?.type).toBe("string");
    // The default must stay what every job ran on before the input existed.
    expect(JSON.parse(String(input?.default))).toBe("ubuntu-latest");
  });

  test("runs every job where the input says", async () => {
    for (const job of Object.values((await workflow(file)).jobs)) {
      expect(job["runs-on"]).toBe("${{ fromJSON(inputs.runs-on) }}");
    }
  });

  test("checks a self-hosted runner for every command its steps call, and only there", async () => {
    for (const [name, job] of Object.entries((await workflow(file)).jobs)) {
      const check = job.steps[0];
      expect(check?.uses, `${name}: first step`).toBe(CHECK);
      expect(check?.if).toBe("runner.environment == 'self-hosted'");
      const listed = String(check?.with?.tools ?? "").split(/\s+/).filter(Boolean);
      expect(listed, `${name}: tools`).toEqual(expect.arrayContaining(commandsUsed(job)));
    }
  });
});

const tools = Bun.YAML.parse(await Bun.file(`${root}/.github/actions/runner-tools/action.yml`).text()) as {
  runs: { steps: Step[] };
};
const script = tools.runs.steps[0]?.run ?? "";

describe("runner-tools", () => {
  test("passes quietly when every tool is there", async () => {
    const r = await runStep(script, { TOOLS: "bash jq" });
    expect(r.exitCode).toBe(0);
    expect(r.stdout).not.toContain("::error");
  });

  test("fails naming each missing tool", async () => {
    const r = await runStep(script, { TOOLS: "bash fleet-no-such-tool jq fleet-nor-this" });
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toContain(
      "::error title=Runner is missing tools::This runner has no fleet-no-such-tool fleet-nor-this on PATH.",
    );
  });
});
