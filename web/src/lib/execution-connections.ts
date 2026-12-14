/** Public metadata only. Provider credentials never belong in these payloads. */
export interface ExecutionProvider {
  id: string;
  name: string;
  setup: string[];
  capabilities: string[];
}
export interface ExecutionConnection {
  id: string;
  scope: string;
  provider: string;
  name: string;
  service: string;
  bindingIdentity: string;
  revision: number;
  disconnected: boolean;
  readiness: 'unchecked' | 'connected' | 'unavailable';
  checkedAt?: string;
  endpoint?: string;
  auth?: string;
  guided?: boolean;
  audience?: string;
  tenant?: string;
  subscription?: string;
  account?: string;
  issueCode?: string;
}
export interface ExecutionConnections {
  connections: ExecutionConnection[];
  providers: ExecutionProvider[];
  scope: string;
}
