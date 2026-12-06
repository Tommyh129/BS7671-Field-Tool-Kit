export type BackHandler = () => boolean | Promise<boolean>;

export function createBackDispatcher() {
  const handlers: { handler: BackHandler; priority: number }[] = [];
  let handling = false;
  return {
    register(handler: BackHandler, priority = 0) {
      const entry = { handler, priority };
      handlers.push(entry);
      return () => {
        const index = handlers.indexOf(entry);
        if (index !== -1) handlers.splice(index, 1);
      };
    },
    async dispatch() {
      if (handling) return;
      handling = true;
      try {
        // Higher layers win; within a layer the newest mounted screen wins.
        const stack = [...handlers].reverse().sort((a, b) => b.priority - a.priority);
        for (const entry of stack) {
          if (handlers.includes(entry) && await entry.handler()) break;
        }
      } finally {
        handling = false;
      }
    },
  };
}

export const backNavigation = createBackDispatcher();

interface BackPlugin {
  addListener(event: 'backButton', callback: () => void): Promise<{ remove(): Promise<void> }>;
}

export function connectAndroidBack(plugin: BackPlugin, dispatch: () => Promise<void>) {
  let disposed = false;
  let handle: { remove(): Promise<void> } | undefined;
  const report = () => console.warn('Android Back navigation could not complete.');
  void plugin.addListener('backButton', () => {
    if (!disposed) void dispatch().catch(report);
  }).then(listener => {
    if (disposed) void listener.remove().catch(report);
    else handle = listener;
  }).catch(report);
  return () => {
    disposed = true;
    if (handle) void handle.remove().catch(report);
  };
}
