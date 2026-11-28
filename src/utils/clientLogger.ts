export type ClientLogLevel = 'INFO' | 'WARN' | 'ERROR';
export type ClientLogSource = 'PLAYER' | 'WS' | 'DIAG';

interface QueuedClientLog {
  ts: string;
  level: ClientLogLevel;
  source: ClientLogSource;
  camera?: string;
  message: string;
  detail?: string;
}

const queue: QueuedClientLog[] = [];
let flushTimer: number | null = null;

function flushNow() {
  if (flushTimer !== null) {
    window.clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (queue.length === 0) return;

  const batch = queue.splice(0, 40);
  try {
    void fetch('/api/logs/client', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entries: batch }),
      keepalive: true,
    }).catch(() => {
      // silent
    });
  } catch {
    // silent
  }

  if (queue.length > 0) {
    flushTimer = window.setTimeout(flushNow, 500);
  }
}

export function clientLog(
  level: ClientLogLevel,
  source: ClientLogSource,
  message: string,
  opts?: { camera?: string; detail?: string }
) {
  if (typeof window === 'undefined') return;
  if (queue.length >= 120) {
    queue.shift();
  }
  queue.push({
    ts: new Date().toISOString(),
    level,
    source,
    camera: opts?.camera,
    message,
    detail: opts?.detail,
  });

  if (level === 'ERROR' || queue.length >= 12) {
    flushNow();
  } else if (flushTimer === null) {
    flushTimer = window.setTimeout(flushNow, 1500);
  }
}
