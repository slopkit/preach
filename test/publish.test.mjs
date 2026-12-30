import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../scripts/publish.sh", import.meta.url));
const TOOLS = ["bash", "sh", "base64", "chmod", "dirname", "find", "grep", "sed", "tr", "wc"];

/** Answers a listing as told and only writes a sync down. */
const RCLONE = `#!/bin/sh
case "$1" in
  lsf) printf '%s' "$FAKE_LISTING"; [ -z "$FAKE_LIST_ERROR" ] || { echo "$FAKE_LIST_ERROR" >&2; exit 1; } ;;
  sync) echo "sync $3" >>"$FAKE_LOG" ;;
esac
`;

/** Holds the target's secret; a shell script for the pod runs here, with the pod's rclone. */
const KUBECTL = `#!/bin/sh
case "$1 $*" in
  "get "*secret*) printf fake | base64 ;;
  "exec "*"/bin/sh -c"*)
    while [ "$1" != "-c" ]; do shift; done
    PATH="$FAKE_POD_BIN:$PATH" AWS_ACCESS_KEY_ID=fake AWS_SECRET_ACCESS_KEY=fake \\
      AWS_ENDPOINT_URL=fake BUCKET=fake /bin/sh -c "$2" ;;
esac
`;

/** Runs publish.sh for a prefix that lists as given, with nothing real on PATH. */
function publish(t, upload, { listing = "", error = "" } = {}) {
  const root = mkdtempSync(join(tmpdir(), "preach-publish-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = (name) => {
    mkdirSync(join(root, name));
    return join(root, name);
  };
  const [bin, pod, dist] = [dir("bin"), dir("pod"), dir("dist")];
  const fake = (path, body) => {
    writeFileSync(path, body);
    chmodSync(path, 0o755);
  };
  for (const tool of TOOLS) {
    const path = execFileSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim();
    symlinkSync(path, join(bin, tool));
  }
  fake(join(bin, "kubectl"), KUBECTL);
  fake(join(upload === "local rclone" ? bin : pod, "rclone"), RCLONE);
  writeFileSync(join(dist, ".preach"), "");
  const log = join(root, "log");
  writeFileSync(log, "");
  const run = spawnSync(join(bin, "bash"), [SCRIPT], {
    encoding: "utf8",
    env: {
      PATH: bin,
      PREACH_DIST: dist,
      PREACH_TARGET_APP: "site",
      FAKE_POD_BIN: pod,
      FAKE_LISTING: listing,
      FAKE_LIST_ERROR: error,
      FAKE_LOG: log,
    },
  });
  assert.match(run.stdout, new RegExp(`upload: ${upload}`));
  return { code: run.status, stderr: run.stderr, synced: readFileSync(log, "utf8") };
}

for (const upload of ["local rclone", "in-cluster rclone pod"]) {
  test(`${upload}: a prefix that cannot be listed is not published to`, (t) => {
    const { code, stderr, synced } = publish(t, upload, { error: "AccessDenied: 403" });
    assert.equal(synced, "");
    assert.notEqual(code, 0);
    assert.match(stderr, /cannot list docs/);
    assert.match(stderr, /AccessDenied: 403/);
  });

  test(`${upload}: a prefix with other content is not published to`, (t) => {
    const { code, stderr, synced } = publish(t, upload, { listing: "index.html\n" });
    assert.equal(synced, "");
    assert.notEqual(code, 0);
    assert.match(stderr, /no \.preach marker/);
  });

  test(`${upload}: an empty prefix and an own one are published to`, (t) => {
    for (const listing of ["", ".preach\nindex.html\n"]) {
      const { code, synced } = publish(t, upload, { listing });
      assert.equal(synced, "sync dst:fake/docs\n");
      assert.equal(code, 0);
    }
  });
}
