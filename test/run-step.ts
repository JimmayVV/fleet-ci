// Runs one `run:` step of a workflow in this repo the way GitHub would (bash -eo
// pipefail), with test/bin first on PATH so `gh` and `sleep` are fakes.
//
// The fake gh answers from raw, API-shaped JSON and applies the step's own --jq
// filter with the real jq, so the filters are tested too:
// - FAKE_COMMENTS and FAKE_RUNS answer issue comments and Actions runs;
// - FAKE_API is a JSON object of path suffix → response for any other `gh api` read
//   (a path with no entry is a 404); writes (-X POST/PATCH) succeed silently;
// - FAKE_HEAD_NOW answers `gh pr view --json headRefOid`;
// - `gh pr comment --body-file F` copies F to FAKE_POSTED.
// Every gh call is recorded, one per line, in the result's `calls`.

const root = `${import.meta.dir}/..`;

type Workflow = { jobs: Record<string, { steps: { name?: string; run?: string }[] }> };

export async function stepScript(workflow: string, job: string, step: string): Promise<string> {
  const wf = Bun.YAML.parse(await Bun.file(`${root}/.github/workflows/${workflow}`).text()) as Workflow;
  const run = wf.jobs[job]?.steps.find((s) => s.name === step)?.run;
  if (!run) throw new Error(`no run step "${step}" in ${workflow} job ${job}`);
  return run;
}

export type StepResult = { exitCode: number; stdout: string; posted: string | null; calls: string[] };

export async function runStep(script: string, env: Record<string, string>): Promise<StepResult> {
  const tmp = await Bun.$`mktemp -d`.text().then((t) => t.trim());
  const file = `${tmp}/step.sh`;
  const posted = `${tmp}/posted.md`;
  const log = `${tmp}/calls.log`;
  await Bun.write(file, script);
  const res = await Bun.$`bash --noprofile --norc -eo pipefail ${file}`
    .cwd(root)
    .env({
      PATH: `${import.meta.dir}/bin:${process.env.PATH}`,
      RUNNER_TEMP: tmp,
      FAKE_POSTED: posted,
      FAKE_LOG: log,
      ...env,
    })
    .nothrow()
    .quiet();
  const out: StepResult = {
    exitCode: res.exitCode,
    stdout: res.stdout.toString() + res.stderr.toString(),
    posted: null,
    calls: (await Bun.file(log).exists()) ? (await Bun.file(log).text()).split("\n").filter(Boolean) : [],
  };
  if (await Bun.file(posted).exists()) out.posted = await Bun.file(posted).text();
  await Bun.$`rm -rf ${tmp}`.quiet();
  return out;
}
