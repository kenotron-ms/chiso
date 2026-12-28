package loginbackend

import (
	"fmt"
	"os"
	"os/user"
	"strconv"
	"strings"
	"sync"

	"github.com/ebitengine/purego"
)

// Use the public CoreFoundation/OpenDirectory C APIs through purego so the
// release CLI keeps working with CGO_ENABLED=0. Passwords go directly to system
// APIs, never command lines; login requires no GUI or console prompt.
type directoryAPI struct {
	stringCreate func(uintptr, string, uint32) uintptr
	release      func(uintptr)
	nodeCreate   func(uintptr, uintptr, uint32, uintptr) uintptr
	recordCopy   func(uintptr, uintptr, uintptr, uintptr, uintptr) uintptr
	verify       func(uintptr, uintptr, uintptr) bool
}

var loadDirectory = sync.OnceValues(func() (*directoryAPI, error) {
	api := new(directoryAPI)
	for _, framework := range []struct {
		path    string
		symbols map[string]any
	}{
		{"/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", map[string]any{
			"CFStringCreateWithCString": &api.stringCreate,
			"CFRelease":                 &api.release,
		}},
		{"/System/Library/Frameworks/OpenDirectory.framework/OpenDirectory", map[string]any{
			"ODNodeCreateWithNodeType": &api.nodeCreate,
			"ODNodeCopyRecord":         &api.recordCopy,
			"ODRecordVerifyPassword":   &api.verify,
		}},
	} {
		library, err := purego.Dlopen(framework.path, purego.RTLD_NOW|purego.RTLD_LOCAL)
		if err != nil {
			return nil, fmt.Errorf("opendirectory: load framework: %w", err)
		}
		// These system frameworks stay loaded for the process lifetime: the
		// registered function pointers must remain valid across requests.
		for name, target := range framework.symbols {
			symbol, err := purego.Dlsym(library, name)
			if err != nil {
				return nil, fmt.Errorf("opendirectory: resolve %s: %w", name, err)
			}
			purego.RegisterFunc(target, symbol)
		}
	}
	return api, nil
})

type directoryBackend struct {
	api      *directoryAPI
	username string
}

// New authenticates only the effective OS account running Chiso. Resolve its
// directory record at startup as well, so unavailable backends fail closed.
func New() (LoginBackend, error) {
	u, err := user.LookupId(strconv.Itoa(os.Geteuid()))
	if err != nil {
		return nil, fmt.Errorf("opendirectory: determine current user: %w", err)
	}
	if u.Username == "" || strings.ContainsRune(u.Username, 0) {
		return nil, fmt.Errorf("opendirectory: invalid current user")
	}
	api, err := loadDirectory()
	if err != nil {
		return nil, err
	}
	b := &directoryBackend{api: api, username: u.Username}
	record, err := b.record()
	if err != nil {
		return nil, err
	}
	api.release(record)
	return b, nil
}

func (b *directoryBackend) record() (uintptr, error) {
	// kODNodeTypeAuthentication searches the configured authentication path,
	// including local and directory-bound accounts. NULL session is the default.
	node := b.api.nodeCreate(0, 0, 0x2201, 0)
	if node == 0 {
		return 0, fmt.Errorf("opendirectory: open authentication node")
	}
	defer b.api.release(node)
	// kODRecordTypeUsers is the standard OpenDirectory user record type.
	recordType := b.api.stringCreate(0, "dsRecTypeStandard:Users", 0x08000100)
	name := b.api.stringCreate(0, b.username, 0x08000100)
	if recordType != 0 {
		defer b.api.release(recordType)
	}
	if name != 0 {
		defer b.api.release(name)
	}
	if recordType == 0 || name == 0 {
		return 0, fmt.Errorf("opendirectory: create account strings")
	}
	record := b.api.recordCopy(node, recordType, name, 0, 0)
	if record == 0 {
		return 0, fmt.Errorf("opendirectory: find current account")
	}
	return record, nil
}

func (b *directoryBackend) Authenticate(password string) error {
	// CString conversion must never turn an invalid input into a valid prefix.
	if password == "" || strings.ContainsRune(password, 0) {
		return fmt.Errorf("opendirectory: invalid password")
	}
	record, err := b.record()
	if err != nil {
		return err
	}
	defer b.api.release(record)
	secret := b.api.stringCreate(0, password, 0x08000100) // kCFStringEncodingUTF8
	if secret == 0 {
		return fmt.Errorf("opendirectory: invalid password encoding")
	}
	defer b.api.release(secret)
	// No CFError details are requested or logged: callers receive a generic
	// denial on any verification failure, including directory outages.
	if !b.api.verify(record, secret, 0) {
		return fmt.Errorf("opendirectory: authentication failed")
	}
	return nil
}
