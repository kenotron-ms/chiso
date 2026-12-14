/** Public metadata only. Provider credentials never belong in these payloads. */
export interface ExecutionProvider {
  id: string;
  name: string;
  setup: string[];
  capabilities: string[];
}
export interface ExecutionConnection {
  docker?: {context:string;daemonId:string;image:string;network:'none'|'egress';credential:string;memoryMB:number;cpus:number;pids:number;seconds:number};
  readinessReason?: string;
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
}
export interface ExecutionConnections {
  connections: ExecutionConnection[];
  providers: ExecutionProvider[];
  scope: string;
}
