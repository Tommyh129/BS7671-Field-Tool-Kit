import { useEffect, useRef } from 'react';
import { backNavigation, type BackHandler } from '../services/backNavigation';

export function useBackHandler(handler: BackHandler, enabled = true, priority = 0) {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    if (enabled) return backNavigation.register(() => latest.current(), priority);
  }, [enabled, priority]);
}
