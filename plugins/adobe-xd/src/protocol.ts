import type { OpenPreviewInput, RemovePreviewsInput, SavedPreview } from '../mcp/saved-previews.ts';

export type { OpenPreviewInput, SavedPreview };

export type PreviewStatus =
  | { phase: 'idle' }
  | { phase: 'running' }
  | { phase: 'ready'; id: string; screenCount: number; warningCount: number; reused: boolean }
  | { phase: 'failed'; message: string };

declare module 'orca' {
  interface PluginPanelEvents {
    'xd.historyChanged': null;
  }
  interface PluginRequests {
    'view.openEditor': { output: { opened: true } };
    'xd.status': { input: undefined; output: PreviewStatus };
    'xd.start': { input: { url: string }; output: PreviewStatus };
    'xd.history': { input: undefined; output: SavedPreview[] };
    'xd.thumbnail': { input: { id: string }; output: string | null };
    'xd.open': { input: OpenPreviewInput; output: { opened: true } };
    'xd.remove': { input: RemovePreviewsInput; output: { entries: SavedPreview[]; failedIds: string[]; filesRemainingCount: number } };
  }
}
