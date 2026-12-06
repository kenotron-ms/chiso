import { describe, it, expect, vi } from 'vitest';
import { ChisoStore } from '../state';
import { DEFAULT_RESOLVED_CONFIG, parseResolvedConfig } from '../lib/config';

describe('ChisoStore', () => {
  describe('config', () => {
    it('store.config equals DEFAULT_RESOLVED_CONFIG before any config frame', () => {
      const store = new ChisoStore();
      expect(store.config).toEqual(DEFAULT_RESOLVED_CONFIG);
    });

    it('setConfig updates config and notifies listeners', () => {
      const store = new ChisoStore();
      const listener = vi.fn();
      store.subscribe(listener);

      const cfg = parseResolvedConfig({ theme: { palette: 'gruvbox' } });
      store.setConfig(cfg);

      expect(store.config.theme.palette).toBe('gruvbox');
      expect(listener).toHaveBeenCalledTimes(1);
    });
  });
});
