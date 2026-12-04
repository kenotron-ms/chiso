/** Keep file navigation attached to the chat that supplied the path. */
export interface FileReferenceContext {
  sessionId: string;
  remoteHost: string;
  projectPath: string;
}

export interface FileReferenceNavigation extends FileReferenceContext {
  path: string;
  line?: number;
}

export const fileReferenceOpen = 'sdk-file-reference-open';
