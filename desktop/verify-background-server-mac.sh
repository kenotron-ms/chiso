#!/bin/bash
# Real launchd lifecycle in the Mac workflow's disposable GUI session.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${CHISO_RUNNER_KIND:-}" == github-hosted && "$(uname -s)" == Darwin ]]
root="$(mktemp -d /tmp/chiso-bg.XXXXXX)"
label="gui/$(id -u)/io.ampbox.chiso.desktop.server"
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
mkdir -p "$root/internal"
cp -R internal/browserautomation "$root/internal/"
cp desktop/*.go desktop/go.mod desktop/go.sum "$root/build/"
cp -R desktop/assets "$root/build/"
cp desktop/bin/Chiso.app/Contents/MacOS/chiso-server "$root/"
# Exercise the production companion methods without introducing a test-only
# command, environment override or authorization bypass into the shipped app.
cat > "$root/build/verify.go" <<'GO'
package main

import (
 "fmt"
 "os"
 "net/http"
 "net"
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
 before,err:=c.GetLocalStatus(c.token);check(err)
 require(before.Port==8311,"unexpected default port")
 _,err=c.SetServerPort("untrusted",18761)
 require(err!=nil,"port changed without settings authorization")
 for _,bad:=range []int{-1,0,1023,65536}{
  _,err=c.SetServerPort(c.token,bad)
  require(err!=nil,"accepted invalid port")
 }
 port,err:=c.SetServerPort(c.token,18761);check(err)
 require(port.Port==18761&&!port.Installed,"save enabled the service")
 enabled,err:=c.SetBackgroundServer(c.token,true);check(err)
 require(enabled.Installed&&!enabled.Background&&enabled.URL==url,"enable interrupted the running server")
 c.close()
 installed,err:=d.installed();check(err);require(installed,"missing plist")
 url="http://127.0.0.1:18761/"
 require(d.address=="127.0.0.1:18761","saved port missing from plist")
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
 c.token="change"
 _,err=c.startLocalChiso();check(err)
 occupied,err:=net.Listen("tcp4","127.0.0.1:18762");check(err)
 _,err=c.SetServerPort(c.token,18762)
 require(err!=nil,"accepted occupied port")
 status,err:=c.GetLocalStatus(c.token);check(err)
 require(status.Port==18761&&status.URL==url,"conflict changed the service")
 check(occupied.Close())
 status,err=c.SetServerPort(c.token,18762);check(err)
 require(status.PortPending&&status.Port==18762&&status.URL==url,"port changed before Quit")
 same,err=d.job();check(err);require(same==pid,"port edit interrupted server")
 // A reopened app must reconnect even if the previous owner did not get a Quit event.
 pending:=newCompanion()
 original,err:=pending.startLocalChiso();check(err)
 require(original==url,"lost active address while pending")
 c.close()
 c=newCompanion()
 c.token="remove"
 reopened,err=c.startLocalChiso();check(err)
 require(reopened=="http://127.0.0.1:18762/","new port did not take effect on Quit")
 _,err=c.startLocalChiso();check(err)
 status,err=c.SetBackgroundServer(c.token,false);check(err)
 require(!status.Installed&&status.Background,"removal interrupted the running service")
 c.close()
 for range 50{
  if _,err:=os.Stat(d.plist);os.IsNotExist(err){
   if _,err=serviceCommand("/bin/launchctl","print",d.service());err!=nil{
    next:=newCompanion();next.token="check"
    saved,err:=next.GetLocalStatus(next.token);check(err)
    require(!saved.Installed&&saved.Port==18762,"lost port on removal")
    again,err:=next.SetBackgroundServer(next.token,true);check(err)
    require(again.Installed&&again.Port==18762,"re-enabling changed port")
    _,err=next.SetBackgroundServer(next.token,false);check(err)
    fmt.Println("Verified configured port, conflict rejection, reconnect, deferred port change and removal")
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
