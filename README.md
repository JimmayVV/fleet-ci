# fleet-ci

Reusable GitHub Actions for one person's fleet of repos. Each project repo
calls these with a few lines and inherits CI, review, risk tiers, and
auto-merge. Change a policy here, tag it, and Dependabot rolls it out.

## Workflows

| Workflow | Trigger in caller | What it does |
|---|---|---|
| `node-ci.yml` | `pull_request`, `push` to main | Lint, typecheck, test, build, optional Playwright. npm or bun. |
| `risk.yml` | `pull_request` | Labels the PR `risk:low` / `risk:medium` / `risk:high`. Arms auto-merge on low. |
| `claude-review.yml` | `pull_request` | Claude Code review that ends with `VERDICT: clean` or `VERDICT: findings`. |
| `review-automerge.yml` | `issue_comment` (created) | Arms auto-merge on `risk:medium` when the verdict is clean. On `risk:high`, @mentions the owner (or the `notify` input) once the verdict is clean and every run on the head is green, so that email means "this needs you". |
| `dependabot-automerge.yml` | `pull_request` | Arms auto-merge on Dependabot patch and minor updates. |

## Risk tiers

| Tier | Rule | Merge |
|---|---|---|
| low | every file matches a low-risk glob and the diff is under 300 lines | auto on green |
| medium | anything not low or high | auto on green plus a clean bot verdict |
| high | anything under `.github/`, any file matching a repo-defined high-risk glob, or 600+ lines, or more than 3 top-level dirs | human |

Auto-merge only completes when the repo's ruleset requires the CI checks, so
"on green" means the checks the ruleset names.

## Minimal caller

```yaml
# .github/workflows/ci.yml
name: CI
on:
  push: { branches: [main] }
  pull_request:
concurrency:
  group: ${{ github.workflow }}-${{ github.ref }}
  cancel-in-progress: true
jobs:
  ci:
    uses: JimmayVV/fleet-ci/.github/workflows/node-ci.yml@v2
    with:
      package-manager: bun
      playwright: true
```

```yaml
# .github/workflows/risk.yml
name: Risk
on:
  pull_request:
    types: [opened, synchronize, reopened]
jobs:
  risk:
    uses: JimmayVV/fleet-ci/.github/workflows/risk.yml@v2
    with:
      high-paths: |
        convex/**
        **/billing/**
        .github/workflows/release-*.yml
    secrets:
      MERGE_APP_CLIENT_ID: ${{ secrets.MERGE_APP_CLIENT_ID }}
      MERGE_APP_PRIVATE_KEY: ${{ secrets.MERGE_APP_PRIVATE_KEY }}
  dependabot:
    uses: JimmayVV/fleet-ci/.github/workflows/dependabot-automerge.yml@v2
    secrets:
      MERGE_APP_CLIENT_ID: ${{ secrets.MERGE_APP_CLIENT_ID }}
      MERGE_APP_PRIVATE_KEY: ${{ secrets.MERGE_APP_PRIVATE_KEY }}
```

```yaml
# .github/workflows/review.yml
name: Review
on:
  pull_request:
    types: [opened, synchronize]
  issue_comment:
    types: [created]
permissions: {}
jobs:
  review:
    if: github.event_name == 'pull_request'
    permissions: { contents: read, pull-requests: write, issues: read, id-token: write }
    uses: JimmayVV/fleet-ci/.github/workflows/claude-review.yml@v2
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
  arm:
    if: github.event_name == 'issue_comment'
    # actions: read is required on a private repo (see review-automerge.yml).
    permissions: { contents: write, pull-requests: write, actions: read }
    uses: JimmayVV/fleet-ci/.github/workflows/review-automerge.yml@v2
    secrets:
      MERGE_APP_CLIENT_ID: ${{ secrets.MERGE_APP_CLIENT_ID }}
      MERGE_APP_PRIVATE_KEY: ${{ secrets.MERGE_APP_PRIVATE_KEY }}
```

## node-ci inputs worth knowing

| Input | Default | What it does |
|---|---|---|
| `turbo-cache` | `false` | Adds an `actions/cache` step for `.turbo` to every job (checks, test, build, e2e), keyed `turbo-<os>-<sha>` with a `turbo-<os>-` restore prefix, and sets `TURBO_TELEMETRY_DISABLED=1`. Turn it on only when the caller's scripts actually run through Turborepo — the scripts themselves stay whatever the caller's `package.json` says. |

**Node and npm versions (npm callers).** Node comes from `node-version-file`
(`.nvmrc`). npm is the one bundled with that Node, unless `package.json` pins
another in `devEngines.packageManager` that the bundled npm doesn't satisfy.
Then every job installs the pinned range first, so CI resolves and checks the
lockfile with the same npm as local dev. No input to set; repos without a pin,
or whose pin is already satisfied, are unaffected.

Remote caching via Vercel is optional and not wired up here. If a caller wants
it, Turborepo reads `TURBO_TOKEN` and `TURBO_TEAM` from the environment, and the
caller can pass them through `build-secrets`:

```yaml
jobs:
  ci:
    uses: JimmayVV/fleet-ci/.github/workflows/node-ci.yml@v2
    with:
      turbo-cache: true
    secrets:
      build-secrets: |
        TURBO_TOKEN=${{ secrets.TURBO_TOKEN }}
        TURBO_TEAM=${{ secrets.TURBO_TEAM }}
```

Note that `build-secrets` is exported before the build and e2e steps only, so
remote cache would apply to those two jobs; the local `.turbo` cache above
covers all four.

## Self-hosted runners

`risk.yml`, `claude-review.yml`, `review-automerge.yml` and
`dependabot-automerge.yml` take a `runs-on` input: the jobs' runner as a JSON
string, so it can be one label or a list. The default, `'"ubuntu-latest"'`, is
where they always ran, so a caller that doesn't pass it is unaffected.
`node-ci.yml` doesn't take it yet.

```yaml
  risk:
    uses: JimmayVV/fleet-ci/.github/workflows/risk.yml@v2
    with:
      runs-on: '["self-hosted","my-repo"]'
```

- **Who lands there is the caller's call.** A self-hosted runner runs whatever
  the event hands it, and these workflows run on fork PRs, Dependabot PRs and
  every PR comment. Pass an expression that sends only trusted events to your
  runners and everything else to `"ubuntu-latest"`. For a `pull_request` caller
  that trusts only the owner's PRs from a branch of the repo:

  ```yaml
      runs-on: >-
        ${{ github.event.pull_request.head.repo.full_name == github.repository &&
        github.event.pull_request.user.login == github.repository_owner &&
        '["self-hosted","my-repo"]' || '"ubuntu-latest"' }}
  ```

  An `issue_comment` caller has no head repo to read: check
  `github.event.issue.user.login`, the PR's author, instead.
- **What the runner needs on PATH.** GitHub's image has all of these; a bare
  Ubuntu runner may have none:

  | Workflow | Needs |
  |---|---|
  | `claude-review.yml` | `gh`, and `curl` (claude-code-action installs Claude Code with it) |
  | `review-automerge.yml` | `gh`, `jq` |
  | `risk.yml` | `gh`, `python3` |
  | `dependabot-automerge.yml` | `gh` |

  Each job's first step, on a self-hosted runner only, checks for its list and
  fails with "Runner is missing tools" naming what's absent, rather than failing
  a step halfway with "command not found". Bun and Node come from setup actions,
  so the runner needs neither.
- **The arm job waits.** `review-automerge.yml` holds its runner for up to 20
  minutes while it waits for the head's other runs. With a small pool, several PRs
  waiting at once can hold every runner until their waits time out (10 minutes
  each, then "not asking"), so size the pool for it.

## The review bot

`claude-review.yml` posts one comment per run, and its last line is the verdict.

- **How it posts:** it writes the comment to a file with its Write tool and runs
  `gh pr comment --body-file`. A long comment squeezed into one quoted shell
  command was often refused by the tool allowlist, and the run ended without posting.
- **No helper agents:** on a large PR it used to hand slices to background
  agents, and its session ended waiting for them, so nothing was posted. The
  Agent tool is now disallowed.
- **When it doesn't post:** the run fails with "No review verdict", so the check
  goes red instead of passing silently.
- **Diagnosing a failure:** the reviewer's full output is in the run log
  (`show_full_output`). The log holds what the reviewer read and wrote about the PR.
  On a public repo that is public too, like the PR itself.
- **It can't review its own workflow:** claude-code-action skips the review on a
  PR that changes the caller's review workflow, because the file must match the
  default branch's. Such a PR gets a "Review skipped" warning instead of the
  failure, and needs a human review and merge.

## Caller permissions

A caller must grant permissions at least as wide as the workflow it calls,
or the run fails at startup with no logs. Grant them per job (allowed on
`uses:` jobs) so the review job cannot write contents. For a single-job
caller, a top-level block works:

```yaml
permissions:
  contents: write
  pull-requests: write
  issues: read
  id-token: write
```

for risk.yml, review.yml, and dependabot callers; `contents: read` is enough
for node-ci.yml.

## Repo settings each caller needs

- Allow auto-merge enabled (Settings → General). Private repos need a paid plan.
- A ruleset on the default branch that requires the CI status checks and
  zero approving reviews. `rulesets/default-branch.json` is the template;
  edit the check names to match the caller's job names.
- `CLAUDE_CODE_OAUTH_TOKEN` secret for the review workflow.
- `MERGE_APP_CLIENT_ID` and `MERGE_APP_PRIVATE_KEY` secrets, in both Actions and
  Dependabot secrets, so auto-merges deploy and close issues (see "Merge App").
- `dependabot.yml` with a `github-actions` ecosystem so the `@v2` tag here
  gets bumped as a low-risk PR.

## Merge App

GitHub starts no workflow run for an event made with a workflow's
`GITHUB_TOKEN`. Arming auto-merge with it makes the merge
`github-actions[bot]`'s, so the merge starts no `push` run on the base branch
(no deploy). The PR's `Closes #N` issues stay open too: GitHub closes them as
the merger, and the arming token can't write issues. A merge by the App
without the Issues permission left them open the same way (cancun2026 #93).

So risk.yml, review-automerge.yml and dependabot-automerge.yml arm auto-merge
with a token for a GitHub App when the caller passes `MERGE_APP_CLIENT_ID` and
`MERGE_APP_PRIVATE_KEY` (the `merge-token` action). The merge is then the
App's, and both happen. Without the secrets they fall back to `GITHUB_TOKEN`
and warn, "Merging as github-actions".

- **One App for the fleet:** private to the owner's account, installed on each
  caller repo, no webhook. Repository permissions: Contents, Issues, Pull
  requests and Workflows, all read and write (Issues lets the merge close the
  PR's issues; Workflows lets it merge a PR that changes `.github/workflows`,
  such as a Dependabot actions bump). The token each run makes is scoped to
  that repo and expires within the hour. The token asks for every one of these,
  so an App missing one fails the arm step: add a permission to the App, and
  accept it on each installation, before a release that asks for it.
- **Secrets in each caller repo:** the App's client ID and a private key, as
  Actions secrets and again as Dependabot secrets: a Dependabot PR's runs read
  only Dependabot secrets.
- **Pass them through** in the caller's `risk` and `dependabot` jobs and its
  review `arm` job, as in "Minimal caller".

## Releasing a change here

Test a workflow's shell steps in `test/`: `bun test test/` runs each step's real
script with a fake `gh` (see `test/run-step.ts`), and the Self-test workflow runs it
on every PR. A new or changed step gets a test there, including the cases it must
stay silent on.

Merging a PR to `main` is the release. `release.yml` runs Self-test on the merge,
then cuts a semver release (`v2.1.0`, with notes generated from the merged PRs) and
moves the floating `v2` tag to it. Callers use `@v2`, so they pick it up on their
next run. Nobody moves a tag by hand.

- **Patch** (`v2.1.1`) by default.
- **Minor** (`v2.2.0`) when the PR carries the `release:minor` label: a new input,
  workflow or behavior.
- **Major:** a change that would break a caller as it stands (a new permission it
  must grant, a removed input) gets a new major tag instead, and `v2` stays where it
  is. Label the PR `release:major` and the workflow refuses to release it; then
  create `v3.0.0` and `v3` by hand and move callers deliberately.

PRs merged close together can share one release: a run whose commit is no longer
the head of `main` releases nothing, and the next release reads the labels of every
PR since the last one, so the largest bump wins.

To roll back, point `v2` at the previous release:
`git fetch --tags && git tag -f v2 v2.1.0 && git push -f origin v2`.

## Moving a caller from v1 to v2

`v1` is frozen. v2's one breaking change: `review-automerge.yml` needs
`actions: read`, which the caller's `arm` job must grant, or the job fails at startup
with no logs. On a private repo, v1's arm job can never arm a `risk:medium` PR,
because listing the head's workflow runs answers 403 without that permission.

1. Change every `JimmayVV/fleet-ci/...@v1` in the repo's workflows to `@v2`.
2. Add `actions: read` to the `arm` job's `permissions`.

Dependabot's `github-actions` update offers the bump from v1 to v2 as a major, which
`risk.yml` labels high. That PR changes only the tag, so add step 2 to it by hand
before merging.
