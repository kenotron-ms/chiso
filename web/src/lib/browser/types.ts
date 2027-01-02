export type BrowserActor={id:string;name:string;kind:'human'|'agent';native?:boolean};
export type BrowserViewport={width:number;height:number;scale:number};
export type BrowserTabState={id:string;type?:'state';url:string;title:string;canGoBack:boolean;canGoForward:boolean;owner:BrowserActor|null;viewport:BrowserViewport;host:string;backend:'native'|'chromium';generation:string;error?:string;ready?:boolean};
export type BrowserCapabilities={available:boolean;host:string;hostOS:string;backend:'native'|'chromium'};
export type BrowserClientState={tab:BrowserTabState;clientID:string;connected:boolean;error?:string};
export type BrowserInputParams=Record<string,unknown>;
