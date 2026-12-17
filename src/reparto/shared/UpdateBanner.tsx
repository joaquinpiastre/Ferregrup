import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';

// El panel queda abierto todo el día en los celulares y las compus: sin recargar, siguen con la
// versión vieja aunque ya se haya publicado una nueva. Cada minuto (y al volver a la pantalla) se
// fija si hay una versión nueva; si la hay, avisa con un cartel para actualizar. Si el panel estuvo
// sin usar un rato (5 minutos o más en segundo plano), se actualiza solo al volver.

const MAIN_SCRIPT = /\/assets\/index-[\w-]+\.js/;
const IDLE_RELOAD_MS = 5 * 60 * 1000;

function currentScript(): string | null {
  const el = document.querySelector('script[type="module"][src*="/assets/index-"]');
  return el?.getAttribute('src')?.match(MAIN_SCRIPT)?.[0] ?? null;
}

async function publishedScript(): Promise<string | null> {
  const res = await fetch(`/panel?v=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) return null;
  return (await res.text()).match(MAIN_SCRIPT)?.[0] ?? null;
}

export default function UpdateBanner() {
  const [outdated, setOutdated] = useState(false);

  useEffect(() => {
    const mine = currentScript();
    if (!import.meta.env.PROD || !mine) return;
    let hiddenAt: number | null = null;
    let stopped = false;

    async function check(): Promise<boolean> {
      try {
        const live = await publishedScript();
        const isOld = !!live && live !== mine;
        if (isOld && !stopped) setOutdated(true);
        return isOld;
      } catch {
        return false;
      }
    }

    function onVisibility() {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        return;
      }
      const away = hiddenAt === null ? 0 : Date.now() - hiddenAt;
      hiddenAt = null;
      void check().then((isOld) => {
        if (isOld && away >= IDLE_RELOAD_MS) window.location.reload();
      });
    }

    const timer = window.setInterval(() => void check(), 60_000);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  if (!outdated) return null;
  return (
    <div
      role="alert"
      style={{
        position: 'fixed', top: 0, left: 0, right: 0, zIndex: 3000, background: '#FE4806', color: '#fff',
        display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, flexWrap: 'wrap', padding: '10px 14px',
        fontWeight: 700, fontSize: 15, boxShadow: '0 2px 12px rgba(0,0,0,0.5)',
      }}
    >
      Hay una versión nueva del sistema.
      <button
        onClick={() => window.location.reload()}
        style={{ background: '#fff', color: '#FE4806', border: 'none', borderRadius: 8, padding: '7px 14px', fontWeight: 800, fontSize: 14, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}
      >
        <RefreshCw size={15} /> Actualizar ahora
      </button>
    </div>
  );
}
