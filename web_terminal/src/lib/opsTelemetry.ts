import { HUB_HTTP } from '../feeds/hub';

type OpsEventType = 'page_view' | 'signup' | 'ib_click' | 'frontend_error' | 'api_error';

const SESSION_KEY = 'nexus_ops_uid';

function getSessionId(): string {
  try {
    let uid = window.localStorage.getItem(SESSION_KEY);
    if (!uid) {
      uid = `u_${Math.random().toString(36).slice(2, 10)}`;
      window.localStorage.setItem(SESSION_KEY, uid);
    }
    return uid;
  } catch {
    return 'anon';
  }
}

/** Fire-and-forget local telemetry to FastAPI data_hub (/api/ops/event). Never throws. */
export function emitOpsEvent(
  event_type: OpsEventType,
  extra?: { source?: string; slug?: string; campaign?: string; detail?: string },
): void {
  try {
    const params = new URLSearchParams(window.location.search);
    const payload = {
      event_type,
      user_id: getSessionId(),
      source: extra?.source ?? params.get('utm_source') ?? 'terminal_local',
      slug: extra?.slug ?? window.location.pathname,
      campaign: extra?.campaign ?? params.get('utm_campaign') ?? '',
      detail: (extra?.detail ?? '').slice(0, 180),
    };
    const url = `${HUB_HTTP}/api/ops/event`;
    void fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => {
      /* silent no-op when local hub is offline */
    });
  } catch {
    /* ignore */
  }
}

export function trackIbClick(slug: string, campaign = ''): void {
  emitOpsEvent('ib_click', { source: 'terminal_cta', slug, campaign });
}

export function trackSignup(source = 'terminal_local', campaign = ''): void {
  emitOpsEvent('signup', { source, campaign });
}

/** Attach lightweight global JS error listeners and record one local session page_view. */
export function initLocalOpsTelemetry(): () => void {
  emitOpsEvent('page_view');

  const onError = (ev: ErrorEvent) => {
    emitOpsEvent('frontend_error', { detail: ev.message || 'window.onerror' });
  };
  const onRejection = (ev: PromiseRejectionEvent) => {
    const reason = ev.reason instanceof Error ? ev.reason.message : String(ev.reason ?? 'unhandledrejection');
    emitOpsEvent('frontend_error', { detail: reason });
  };

  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  return () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
  };
}
