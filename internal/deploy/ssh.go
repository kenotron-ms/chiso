package deploy

import (
	"fmt"
	"log"
	"os"
	"os/exec"
	"strings"

	"github.com/kenotron-ms/chiso/internal/agentproc"
)

// Runner abstracts command execution for testability.
type Runner interface {
	Run(name string, args ...string) ([]byte, error)
}

// execRunner implements Runner using exec.Command.
type execRunner struct{}

func (e *execRunner) Run(name string, args ...string) ([]byte, error) {
	return exec.Command(name, args...).CombinedOutput()
}

// Deployer handles deploying chiso to a remote host via SSH.
type Deployer struct {
	runner     Runner
	binaryPath string
}

// New creates a Deployer using the current binary path.
func New() (*Deployer, error) {
	binPath, err := os.Executable()
	if err != nil {
		return nil, fmt.Errorf("get executable path: %w", err)
	}
	return &Deployer{
		runner:     &execRunner{},
		binaryPath: binPath,
	}, nil
}

// Deploy copies the chiso binary to the target host, sets up a systemd
// service, and starts it.
func (d *Deployer) Deploy(target string) error {
	// Stage in the destination filesystem, so publication is atomic. A retry
	// reconciles the same service family and never creates a parallel supervisor.
	staged, err := d.runner.Run("ssh", target, "mktemp /usr/local/bin/.chiso-upload.XXXXXXXX")
	if err != nil {
		return fmt.Errorf("stage deployment: %w", err)
	}
	upload := strings.TrimSpace(string(staged))
	if !strings.HasPrefix(upload, "/usr/local/bin/.chiso-upload.") || strings.ContainsAny(upload, " \t\r\n'\"") {
		return fmt.Errorf("unexpected remote staging path %q", upload)
	}
	if _, err := d.runner.Run("scp", d.binaryPath, target+":"+upload); err != nil {
		// The empty, root-owned staging file is safe to leave for an operator after
		// transfer failure. Never retry a publication with an uncertain receipt.
		return fmt.Errorf("copy binary to %s: %w", upload, err)
	}
	script := deploymentScript(upload)
	if output, err := d.runner.Run("ssh", target, script); err != nil {
		return fmt.Errorf("install remote services (safe to retry after inspecting systemctl status): %w: %s", err, output)
	}

	// 5. Extract hostname from target and report how to reach it
	hostname := target
	if parts := strings.SplitN(target, "@", 2); len(parts) == 2 {
		hostname = parts[1]
	}

	log.Printf("chiso deployed to %s", target)
	log.Printf("URL: http://%s%s", hostname, remotePortSuffix)
	// Deliberately no credential printed here. chiso authenticates
	// browser sessions through its own login flow, not through a shared
	// string; the value this used to print was generated, embedded in the
	// unit, and read by nothing.
	log.Printf("Sign in at that URL. If it is reached through a reverse proxy or a public")
	log.Printf("hostname, set public_origin and behind_reverse_proxy in chiso's config")
	log.Printf("file ON THE REMOTE HOST -- this unit intentionally carries no policy.")

	return nil
}

// remoteAddr is the address the deployed unit binds on the remote host, and
// remotePortSuffix is the matching suffix for the URL reported to the
// operator. Unlike the local install path, --addr stays in THIS unit: it is
// regenerated wholesale on every deploy, nobody hand-edits it, and a remote
// host with no config file would otherwise fall back to a loopback default
// and be unreachable -- while this command cheerfully printed a working URL.
const (
	remoteAddr       = "0.0.0.0:8080"
	remotePortSuffix = ":8080"
)

// deploymentScript runs entirely on the target. Retaining existing service
// names is essential: an old enabled unit must never resurrect a second owner.
func deploymentScript(upload string) string {
	return fmt.Sprintf(`set -eu
exec 9>/var/lock/chiso-deploy.lock
flock -x 9
family=chiso
legacy=0
canonical=0
for unit in muxterm muxterm-sessiond; do
  if [ -e "/etc/systemd/system/$unit.service" ] && [ ! -L "/etc/systemd/system/$unit.service" ]; then legacy=1; fi
done
for unit in chiso chiso-sessiond; do
  if [ -e "/etc/systemd/system/$unit.service" ] && [ ! -L "/etc/systemd/system/$unit.service" ]; then canonical=1; fi
done
if [ "$legacy" = 1 ] && [ "$canonical" = 1 ]; then
  echo 'Mixed chiso.service/muxterm.service system units: reconcile supervisors before retrying.' >&2
  exit 1
fi
if [ "$legacy" = 1 ]; then family=muxterm; fi
alias_family=muxterm
if [ "$family" = muxterm ]; then alias_family=chiso; fi
for suffix in .service -sessiond.service; do
  if [ -e "/etc/systemd/system/chiso$suffix" ] && [ -e "/etc/systemd/system/muxterm$suffix" ] && ! [ "/etc/systemd/system/chiso$suffix" -ef "/etc/systemd/system/muxterm$suffix" ]; then
    echo 'Independent chiso.service/muxterm.service files; reconcile before retrying.' >&2
    exit 1
  fi
done
# Old system units without User/HOME resolved these roots from /. Keep their
# data visible; otherwise use the root account's normal HOME-based directories.
config_root=/root/.config
data_root=/root/.local/share
if [ "$legacy" = 1 ]; then
  if [ -d /.config/muxterm ]; then config_root=/.config; fi
  if [ -d /.local/share/muxterm ] || [ -d /.local/share/chiso ]; then data_root=/.local/share; fi
fi
chmod 755 '%s'
mv -f '%s' /usr/local/bin/chiso
ln -s chiso /usr/local/bin/.muxterm-alias.$$
mv -f /usr/local/bin/.muxterm-alias.$$ /usr/local/bin/muxterm
cat > /etc/systemd/system/%s <<'EOF'
%sEOF
cat > /etc/systemd/system/$family-sessiond.service <<EOF
[Unit]
Description=Chiso session persistence daemon
After=network.target
[Service]
Type=simple
User=root
Environment=HOME=/root
Environment=XDG_CONFIG_HOME=$config_root
Environment=XDG_DATA_HOME=$data_root
Environment=CHISO_SERVICE_SCOPE=system
ExecStart=/usr/local/bin/chiso sessiond
Restart=on-failure
OOMPolicy=continue
Environment=CHISO_AGENT_SLICE_MANAGED=1
RestartSec=5
KillMode=mixed
TimeoutStopSec=20s
[Install]
WantedBy=multi-user.target
Alias=$alias_family-sessiond.service
EOF
cat > /etc/systemd/system/$family.service <<EOF
%s
EOF
# Substitute only controlled service-family and directory constants.
sed -i "s/chiso-sessiond.service/$family-sessiond.service/g; s|CHISO_CONFIG_ROOT|$config_root|g; s|CHISO_DATA_ROOT|$data_root|g; s/CHISO_SERVICE_ALIAS/$alias_family/g" /etc/systemd/system/$family.service
systemctl daemon-reload
systemctl enable --now $family-sessiond.service $family.service
systemctl restart $family.service
`, upload, upload, agentproc.SliceName, agentproc.SliceUnit, systemdUnit(remoteAddr))
}

// systemdUnit is the web half of a deployment. The session daemon is managed
// independently, using the same state roots and installed identity family.
func systemdUnit(addr string) string {
	return fmt.Sprintf(`[Unit]
Description=Chiso remote terminal
After=network.target chiso-sessiond.service
Wants=chiso-sessiond.service
[Service]
User=root
Environment=HOME=/root
Environment=XDG_CONFIG_HOME=CHISO_CONFIG_ROOT
Environment=XDG_DATA_HOME=CHISO_DATA_ROOT
Environment=CHISO_SERVICE_SCOPE=system
ExecStart=/usr/local/bin/chiso serve --addr %s
Restart=on-failure
OOMPolicy=continue
Environment=CHISO_AGENT_SLICE_MANAGED=1
RestartSec=5
[Install]
WantedBy=multi-user.target
Alias=CHISO_SERVICE_ALIAS.service`, addr)
}
