//go:build android

package server

import (
	"database/sql"
	"github.com/ncruces/go-sqlite3/driver"
)

// Android rejects the legacy stat syscalls used by modernc's musl shim.
// Keep the same ledger SQL and DSN through the portable SQLite backend.
func init() { sql.Register("sqlite", &driver.SQLite{}) }
