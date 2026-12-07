// Thin coordination seam between frozen SessiondMessage events / UI intents and
// socket actions + arrangement decisions.
//
// This controller owns NO wire state of its own beyond client-local bookkeeping
// (MRU order, in-flight recovery target). It reads composition/attachment truth
// from the ChisoStore and turns the frozen sessiond message vocabulary into the
// next socket action. Keyed entirely off the frozen message/error-code
// constants -- never hardcoded strings -- so it speaks the same vocabulary as
// sessiond.

import type { ChisoStore } from '../state.js';
import { SessiondType, SessiondErrorCode, type SessiondMessage } from '../types';
import { WorkspaceMru } from './workspace-mru.js';
import { chooseRecoveryTarget } from './workspace-recovery.js';
import { currentLayoutMode } from './breakpoint.js';
import { parseHostRef } from './host-ref.js';
import { voiceInputController } from './voice-input-controller.js';

const LAST_WS_KEY = 'muxterm.lastWorkspaceId';

/**
 * Test-mockable subset of ChisoSocket the controller drives. Keeping this narrow
 * lets tests inject a fakeSocket of plain spies without the full socket.
 */
export interface WorkspaceSocket {
  expectAttachment?(workspaceId:string): void;
  isHostConnected?(host:string): boolean;
  attachWithBreakpoint(workspaceId: string, breakpoint: string): void;
  createWorkspace(name?: string): void;
  listWorkspaces(): void;
  resize(paneId: number, cols: number, rows: number): void;
}

export class WorkspaceController {
  private _mru = new WorkspaceMru();
  // null = not recovering; '' = bootstrap default (attach first listed);
  // otherwise the id of the workspace we are recovering away from.
  private _recoveringFrom: string | null = null;
  // True while we've sent an attach that hasn't yet been confirmed by a
  // composition reply. Prevents the server-pushed workspace-list (sent by
  // attachClient on every new WS connection or immediately after
  // workspace-closed) from triggering a spurious second attach. Without this
  // guard, two compositions arrive: the first correctly restores the saved
  // active pane, but the second resets _activePaneId = panes[0], causing
  // Case 3 in chiso-dock to switch away from the restored pane.
  private _attachInFlight = false;
  private _expectedWorkspace: string | null = null;

  constructor(
    private store: ChisoStore,
    private socket: WorkspaceSocket,
  ) {}

  deferAttachment(): void {
    this._recoveringFrom = null;
    this._expectedWorkspace = null;
    this._attachInFlight = true;
  }

  /** On connect: attach the last workspace if known, else list + attach first. */
  bootstrap(workspaceId?: string): void {
    const stored = workspaceId ?? localStorage.getItem(LAST_WS_KEY);
    if (stored !== null) {
      this._recoveringFrom = null;
      this._expectedWorkspace = stored;
      this._attachInFlight = true;
      this.socket.expectAttachment?.(stored);
      const host = parseHostRef(stored).host;
      if (host && this.socket.isHostConnected && !this.socket.isHostConnected(host)) return;
      voiceInputController.invalidateIfActive();
      this.socket.attachWithBreakpoint(stored, currentLayoutMode());
      return;
    }
    this._expectedWorkspace = null;
    this._attachInFlight = false;
    this._recoveringFrom = '';
    this.socket.listWorkspaces();
  }

  /** Turn a frozen sessiond message into the next socket action. */
  onMessage(msg: SessiondMessage): void {
    switch (msg.type) {
      // attach reply: binds us to a workspace -> record MRU + persist last.
      case SessiondType.Composition: {
        const id = msg.workspaceId ?? '';
        if (this._expectedWorkspace && this._expectedWorkspace !== id) return;
        this._expectedWorkspace = null;
        this._attachInFlight = false; // attach confirmed
        this._mru.touch(id);
        localStorage.setItem(LAST_WS_KEY, id);
        break;
      }

      case SessiondType.WorkspaceClosed: {
        const id = msg.workspaceId ?? '';
        this._mru.forget(id);
        // Only recover when WE lost our active workspace (store already detached
        // to null) or the closed one is still our attachment. The daemon
        // guarantees an authoritative workspace-list immediately after this
        // lifecycle event; asking for another list races that reply and can
        // cause a duplicate survivor attach.
        if (
          this._recoveringFrom === null &&
          (this.store.attached === id || this.store.attached === null)
        ) {
          this._recoveringFrom = id;
        }
        break;
      }

      case SessiondType.Error: {
        if (msg.code === SessiondErrorCode.UnknownWorkspace) {
          const stale = msg.workspaceId ?? '';
          if (localStorage.getItem(LAST_WS_KEY) === stale) {
            localStorage.removeItem(LAST_WS_KEY);
          }
          this._expectedWorkspace = null;
          this._attachInFlight = false;
          this._recoveringFrom = stale;
          this.socket.listWorkspaces();
        }
        // Non-recovery errors (e.g. pane-spawn-failed) are ignored here.
        break;
      }

      case SessiondType.WorkspaceList: {
        if (this._recoveringFrom !== null) {
          const target = chooseRecoveryTarget(
            msg.workspaces ?? [],
            this._recoveringFrom,
            this._mru.order(),
          );
          this._recoveringFrom = null;
          if (target.action === 'attach') {
            this._attachInFlight = true;
            voiceInputController.invalidateIfActive();
            this._expectedWorkspace = target.workspaceId;
            this.socket.attachWithBreakpoint(target.workspaceId, currentLayoutMode());
          } else {
            this.socket.createWorkspace();
          }
        } else if (!this._attachInFlight && this.store.attached === null && (msg.workspaces ?? []).length > 0) {
          // The active workspace was deleted (e.g. user closed it). Pick the best
          // surviving workspace from MRU and attach automatically.
          // Guard: skip if bootstrap() already sent a direct attach (_attachInFlight).
          // The server pushes a workspace-list on every new connection (via attachClient)
          // which arrives while the bootstrap attach is still in flight. Without the
          // guard, this branch fires a second attach → second composition → resets
          // _activePaneId = panes[0], overriding the layout-restored active pane.
          const target = chooseRecoveryTarget(msg.workspaces ?? [], '', this._mru.order());
          if (target.action === 'attach') {
            this._attachInFlight = true;
            voiceInputController.invalidateIfActive();
            this._expectedWorkspace = target.workspaceId;
            this.socket.attachWithBreakpoint(target.workspaceId, currentLayoutMode());
          }
        }
        break;
      }

      // no-survivor recovery path: attach the freshly-created workspace.
      case SessiondType.WorkspaceCreated: {
        if (this._expectedWorkspace && this._expectedWorkspace !== msg.workspaceId) return;
        this._expectedWorkspace = msg.workspaceId ?? '';
        this._attachInFlight = true;
        voiceInputController.invalidateIfActive();
        this.socket.attachWithBreakpoint(msg.workspaceId ?? '', currentLayoutMode());
        break;
      }

      default:
        break;
    }
  }

  /** Active-view-wins: forward a pane resize for the focused composition. */
  reportResize(paneId: number, cols: number, rows: number): void {
    this.socket.resize(paneId, cols, rows);
  }
}
