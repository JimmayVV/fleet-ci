// Works out the next fleet-ci release from the repo's tags and the merged PR's labels.
//
// Releases are semver tags (v2.1.0). The floating major tag (v2) points at the newest
// one, and callers use the floating tag. A PR labeled release:minor bumps the minor,
// anything else bumps the patch. release:major is refused: a breaking change gets a
// new major tag by hand, so no caller receives it without choosing to.
//
// CLI: TAGS and LABELS are newline-separated. Prints `key=value` lines for
// $GITHUB_OUTPUT: version, major and prev, or skip with the reason.

export type Next =
  | { version: string; major: string; prev: string }
  | { skip: string };

const SEMVER = /^v(\d+)\.(\d+)\.(\d+)$/;
const MAJOR = /^v(\d+)$/;

export function nextVersion(tags: string[], labels: string[]): Next {
  const releases = tags
    .map((t) => SEMVER.exec(t))
    .filter((m) => m !== null)
    .map((m) => ({ tag: m[0], v: [Number(m[1]), Number(m[2]), Number(m[3])] as const }))
    .sort((a, b) => b.v[0] - a.v[0] || b.v[1] - a.v[1] || b.v[2] - a.v[2]);
  const latest = releases[0];

  // Before the first semver release, start from the highest floating major tag
  // (v2 means 2.0.0), and use that tag as the start of the release notes.
  const majors = tags
    .map((t) => MAJOR.exec(t))
    .filter((m) => m !== null)
    .map((m) => Number(m[1]));
  const base = latest?.v ?? (majors.length ? ([Math.max(...majors), 0, 0] as const) : null);
  if (!base) return { skip: "no v<major> or v<major>.<minor>.<patch> tag to release from" };
  const prev = latest?.tag ?? `v${base[0]}`;

  if (labels.includes("release:major")) {
    return { skip: `release:major: a breaking change gets v${base[0] + 1} by hand, so no caller receives it unasked` };
  }
  const [major, minor, patch] = base;
  const version = labels.includes("release:minor") ? `v${major}.${minor + 1}.0` : `v${major}.${minor}.${patch + 1}`;
  return { version, major: `v${major}`, prev };
}

if (import.meta.main) {
  const lines = (name: string) => (process.env[name] ?? "").split("\n").map((s) => s.trim()).filter(Boolean);
  const next = nextVersion(lines("TAGS"), lines("LABELS"));
  for (const [key, value] of Object.entries(next)) console.log(`${key}=${value}`);
}
