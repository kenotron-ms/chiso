package service

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

type Commander interface {
	Run(name string, args ...string) ([]byte, error)
}

func SystemdUnitPath() string {
	home, _ := os.UserHomeDir()
	return compatibleServicePath(filepath.Join(home, ".config", "systemd", "user"), "chiso.service", "muxterm.service")
}

func SessiondSystemdUnitPath() string {
	home, _ := os.UserHomeDir()
	return compatibleServicePath(filepath.Join(home, ".config", "systemd", "user"), "chiso-sessiond.service", "muxterm-sessiond.service")
}

func LaunchdPlistPath() string {
	home, _ := os.UserHomeDir()
	return compatibleServicePath(filepath.Join(home, "Library", "LaunchAgents"), "com.chiso.plist", "com.muxterm.plist")
}

// Keep the installed service identity on upgrades. Renaming an enabled unit
// would leave the old supervisor able to launch a second server/daemon.
func compatibleServicePath(dir, canonical, legacy string) string {
	if strings.HasSuffix(canonical, ".service") {
		family, _ := installedFamily(dir)
		if family == "muxterm" {
			return filepath.Join(dir, legacy)
		}
	} else {
		a, ae := os.Lstat(filepath.Join(dir, canonical))
		_, be := os.Stat(filepath.Join(dir, legacy))
		if be == nil && (ae != nil || a.Mode()&os.ModeSymlink != 0) {
			return filepath.Join(dir, legacy)
		}
	}
	return filepath.Join(dir, canonical)
}

func installedFamily(dir string) (string, error) {
	family := ""
	for _, suffix := range []string{".service", "-sessiond.service"} {
		a, b := filepath.Join(dir, "chiso"+suffix), filepath.Join(dir, "muxterm"+suffix)
		ai, ae := os.Stat(a)
		bi, be := os.Stat(b)
		if ae != nil && !os.IsNotExist(ae) {
			return "", ae
		}
		if be != nil && !os.IsNotExist(be) {
			return "", be
		}
		current := ""
		if ae == nil && be == nil {
			if !os.SameFile(ai, bi) {
				return "", fmt.Errorf("independent chiso.service/muxterm.service supervisors %s and %s; reconcile before installing", a, b)
			}
			link, err := os.Lstat(a)
			if err != nil {
				return "", err
			}
			current = "chiso"
			if link.Mode()&os.ModeSymlink != 0 {
				current = "muxterm"
			}
		} else if ae == nil {
			current = "chiso"
		} else if be == nil {
			current = "muxterm"
		}
		if current != "" {
			if family != "" && current != family {
				return "", fmt.Errorf("mixed chiso.service/muxterm.service families in %s; reconcile before installing", dir)
			}
			family = current
		}
	}
	if family == "" {
		family = "chiso"
	}
	return family, nil
}

// ValidateServiceIdentity refuses independent supervisors before configuration
// is rewritten. Paired systemd aliases are the same service, not duplicates.
func ValidateServiceIdentity() error {
	home, _ := os.UserHomeDir()
	if DetectPlatform() == "darwin" {
		dir := filepath.Join(home, "Library", "LaunchAgents")
		a, ae := os.Stat(filepath.Join(dir, "com.chiso.plist"))
		b, be := os.Stat(filepath.Join(dir, "com.muxterm.plist"))
		if ae == nil && be == nil && !os.SameFile(a, b) {
			return fmt.Errorf("independent com.chiso/com.muxterm launch agents; reconcile before installing")
		}
		return nil
	}
	_, err := installedFamily(filepath.Join(home, ".config", "systemd", "user"))
	return err
}

// ManagedSystemdUnits resolves the scope recorded by the deployer. Local
// installations use the user manager; deployments use the system manager.
func ManagedSystemdUnits(system bool) (string, string) {
	if system {
		return filepath.Base(compatibleServicePath("/etc/systemd/system", "chiso.service", "muxterm.service")), filepath.Base(compatibleServicePath("/etc/systemd/system", "chiso-sessiond.service", "muxterm-sessiond.service"))
	}
	return filepath.Base(SystemdUnitPath()), filepath.Base(SessiondSystemdUnitPath())
}
