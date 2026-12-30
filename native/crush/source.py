#!/usr/bin/env python3
"""Prepare the pinned Crush source with Chiso's identity-aware native queue API."""
import fcntl
import hashlib
import json
import os
import pathlib
import re
import shutil
import subprocess
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
VERSION = "v1.2.2-0.20261225223547-04b3db339972"


def replace(source, relative, old, new):
    path = source / relative
    text = path.read_text()
    assert text.count(old) == 1, f"Review Crush steering patch: {relative}"
    path.chmod(0o644)
    path.write_text(text.replace(old, new))


def writable_remove(function, path, _error):
    os.chmod(pathlib.Path(path).parent, 0o755)
    os.chmod(path, 0o755)
    function(path)


def prepare():
    for mod in (HERE / "go.mod", HERE.parents[1] / "go.mod"):
        assert re.search(r"github.com/charmbracelet/crush\s+" + re.escape(VERSION) + r"(?:\s|$)", mod.read_text()), "Review steering extension for new Crush revision"
    patches = sorted((HERE / "patches").glob("*"))
    fingerprint = hashlib.sha256(VERSION.encode() + (HERE / "upstream/go.mod").read_bytes() + pathlib.Path(__file__).read_bytes()
                                 + b"".join(p.name.encode() + p.read_bytes() for p in patches)).hexdigest()
    source = HERE / "upstream"
    with (HERE / ".source.lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        with tempfile.TemporaryDirectory(prefix=".source-stage-", dir=HERE) as temporary:
            seed = pathlib.Path(temporary)
            (seed / "go.mod").write_text("module chiso.local/source\n\ngo 1.27.5\n")
            module = json.loads(subprocess.check_output([
                "go", "mod", "download", "-json", "github.com/charmbracelet/crush@" + VERSION
            ], cwd=seed, text=True))
            assert module["Version"] == VERSION
            assert (pathlib.Path(module["Dir"]) / "go.mod").read_bytes() == (source / "go.mod").read_bytes(), "Review pinned Crush module metadata"
            prepared = pathlib.Path(temporary) / "upstream"
            shutil.copytree(module["Dir"], prepared)
            prepared.chmod(0o755)
            for path in prepared.rglob("*"):
                if path.is_dir():
                    path.chmod(0o755)
            apply_steering(prepared)
            apply_accounts(prepared)
            (prepared / ".chiso-source").write_text(fingerprint)
            shutil.rmtree(source, onerror=writable_remove)
            shutil.move(str(prepared), source)
    return source


def apply_accounts(source):
    # Keep native model entitlement, sign-in and refresh logic. Scope the
    # machine-owned file to the account, including reloads and child workspaces.
    load = "internal/config/load.go"
    replace(source, load, "configPaths := lookupConfigs(workingDir)", """
    return loadWithAccount(ctx, workingDir, dataDir, debug, GlobalConfigData())
}

func (s *ConfigStore) ChisoAccount() string { return s.globalDataPath }

func LoadWithAccount(ctx context.Context, workingDir, dataDir string, debug bool, account string) (*ConfigStore, error) {
    if account == "" || account == GlobalConfigData() { return Load(ctx,workingDir,dataDir,debug) }
    return loadWithAccount(ctx,workingDir,dataDir,debug,account)
}

func accountConfigs(dir, account string) []string {
    paths := lookupConfigs(dir)
    for i, path := range paths {
        if path == GlobalConfigData() {paths[i]=account}
    }
    return paths
}

func loadWithAccount(ctx context.Context, workingDir, dataDir string, debug bool, account string) (*ConfigStore, error) {
    configPaths := accountConfigs(workingDir, account)""")
    replace(source, load, "globalDataPath: GlobalConfigData(),", "globalDataPath: account,")
    replace(source, "internal/config/store.go", "configPaths := lookupConfigs(s.workingDir)",
            "configPaths := accountConfigs(s.workingDir,s.globalDataPath)")
    replace(source, "internal/backend/backend.go", "config.Init(context.Background(), args.Path, args.DataDir, args.Debug)",
            "config.LoadWithAccount(context.Background(), args.Path, args.DataDir, args.Debug, b.cfg.ChisoAccount())")


def apply_steering(source):
    for patch in (HERE / "patches").glob("*.go.txt"):
        target = source / "internal/agent" / patch.name.removesuffix(".txt")
        target.write_bytes(patch.read_bytes())
    replace(source, "internal/agent/agent.go", "\tRunID string\n", "\tRunID string\n\tChisoSteering *ChisoSteering\n")
    replace(source, "internal/agent/agent.go", 'if queued.RunID != "" {', 'if queued.RunID != "" && !chisoPending(queued) {')
    replace(source, "internal/agent/agent.go", '\treturn msg, nil\n}\n\n// todoReminder', '\tchisoConsumed(call, msg.ID)\n\treturn msg, nil\n}\n\n// todoReminder')
    replace(source, "internal/agent/agent.go", '\tdefer mu.Unlock()\n\n\t// Cancel regular requests.', '\tdefer mu.Unlock()\n\ta.chisoCancelLocked(sessionID)\n}\n\nfunc (a *sessionAgent) chisoCancelLocked(sessionID string) {\n\t// Cancel regular requests.')
    replace(source, "internal/agent/session_lease.go", "\tclientID string\n", "\tclientID string\n\trunID string\n")
    replace(source, "internal/agent/session_lease.go", "\t\tlease = a.lease(ctx, call.SessionID, call.ClientID)", "\t\tlease = a.lease(ctx, call.SessionID, call.ClientID)\n\t\tlease.runID = call.RunID")
    replace(source, "internal/agent/session_lease.go", "\t\tout := a.runTurn(ctx, lease.ctx, *call)", '\t\tchisoStarted(a, call.SessionID, call.RunID)\n\t\tout := a.runTurn(ctx, lease.ctx, *call)')
    replace(source, "internal/agent/session_lease.go", 'a.nextCall(ctx, lease))', 'a.nextCall(ctx, lease, nil))')
    replace(source, "internal/agent/session_lease.go", '\t\ta.announceTurn(ctx, *call, out)\n\t\tnext := a.nextCall(ctx, lease)', '\t\tnext := a.nextCall(ctx, lease, call)\n\t\tif next != nil && chisoPending(*next) && next.RunID == call.RunID { out.continued = true }\n\t\ta.announceTurn(ctx, *call, out)')
    replace(source, "internal/agent/session_lease.go", 'nextCall(ctx context.Context, lease *sessionLease)', 'nextCall(ctx context.Context, lease *sessionLease, current *SessionAgentCall)')
    replace(source, "internal/agent/session_lease.go", '\t\tnext, keep = &keep[0], keep[1:]', '\t\tnext, keep = chisoContinuation(current, &keep[0]), keep[1:]')
    replace(source, "internal/agent/session_lease.go", "\t\tlease.clientID = next.ClientID", "\t\tlease.clientID = next.ClientID\n\t\tlease.runID = next.RunID")


if __name__ == "__main__":
    prepare()
