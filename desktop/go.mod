module github.com/kenotron-ms/chiso/desktop

go 1.27.5

require (
	github.com/kenotron-ms/chiso v0.0.0
	github.com/wailsapp/wails/v3 v3.0.0-beta.28
	golang.org/x/sys v0.51.0
)

require (
	github.com/adrg/xdg v0.5.3 // indirect
	github.com/anchorbrowser/govnc v0.1.1-0.20261021133657-7e0e1c7c0ff8 // indirect
	github.com/coder/websocket v1.8.15 // indirect
	github.com/go-ole/go-ole v1.3.0 // indirect
	github.com/godbus/dbus/v5 v5.2.2 // indirect
	github.com/mattn/go-colorable v0.1.14 // indirect
	github.com/mattn/go-isatty v0.0.24 // indirect
	golang.org/x/mod v0.37.0 // indirect
)

replace github.com/kenotron-ms/chiso => ..

replace github.com/charmbracelet/crush/chisoembedded => ../native/crush
