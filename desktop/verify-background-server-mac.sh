#!/bin/bash
# Real launchd lifecycle in the Mac workflow's disposable GUI session.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${CHISO_RUNNER_KIND:-}" == github-hosted && "$(uname -s)" == Darwin ]]
root="$(mktemp -d /tmp/chiso-bg.XXXXXX)"
label="gui/$(id -u)/io.ampbox.muxterm.desktop.server"
if launchctl print "$label" >/dev/null 2>&1; then
  echo 'Desktop service label already in use'
  exit 1
fi
cleanup() {
  launchctl bootout "$label" 2>/dev/null || true
  rm -rf "$root"
}
trap cleanup EXIT
mkdir -p "$root/home" "$root/build"
cp desktop/*.go desktop/go.mod desktop/go.sum "$root/build/"
cp -R desktop/assets "$root/build/"
cp desktop/bin/Muxterm.app/Contents/MacOS/muxterm-server "$root/"
# Exercise the production companion methods without introducing a test-only
# command, environment override or authorization bypass into the shipped app.
cat > "$root/build/verify.go" <<'GO'
package main

import (
 "fmt"
 "os"
 "net/http"
 "time"
)

func require(ok bool, msg string) {
 if !ok { panic(msg) }
}
func check(err error) { if err!=nil {panic(err)} }
func init(){
 c:=newCompanion()
 c.token="local-fixture"
 url,err:=c.startLocalChiso();check(err)
 d,err:=desktopServerPaths();check(err)
 _,err=c.SetBackgroundServer("untrusted",true)
 require(err!=nil,"missing settings authorization")
 enabled,err:=c.SetBackgroundServer(c.token,true);check(err)
 require(enabled.Installed&&!enabled.Background&&enabled.URL==url,"enable interrupted the running server")
 c.close()
 installed,err:=d.installed();check(err);require(installed,"missing plist")
 check(d.start())
 pid,err:=d.job();check(err);require(pid!="","missing launchd process")
 fmt.Println("Background server listening",url)
 c=newCompanion()
 c.token="reopened"
 reopened,err:=c.startLocalChiso();check(err)
 require(reopened==url,"unexpected address change")
 c.close()
 same,err:=d.job();check(err);require(same==pid,"reopening replaced the service")
 response,err:=http.Get(url+"api/health");check(err);response.Body.Close()
 require(response.StatusCode==200,"server stopped on quit")
 c=newCompanion()
 c.token="remove"
 _,err=c.startLocalChiso();check(err)
 status,err:=c.SetBackgroundServer(c.token,false);check(err)
 require(!status.Installed&&status.Background,"removal interrupted the running service")
 c.close()
 for range 50{
  if _,err:=os.Stat(d.plist);os.IsNotExist(err){
   if _,err=serviceCommand("/bin/launchctl","print",d.service());err!=nil{
    fmt.Println("Verified install, restart, reconnect, quit and removal")
    os.Exit(0)
   }
  }
  time.Sleep(100*time.Millisecond)
 }
 panic("login item still registered")
}
GO
(cd "$root/build" && go build -tags production -o "$root/verify" .)
HOME="$root/home" "$root/verify"
