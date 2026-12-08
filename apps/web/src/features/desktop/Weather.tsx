/**
 * Погода на рабочем столе: снег, дождь, вьюга или солнечно. Лёгкий слой из частиц
 * поверх обоев (не мешает кликам). Включается в меню «Рабочий стол».
 */
import { useMemo, type CSSProperties } from 'react';
import { usePrefs } from '../../shared/stores/prefs';

type Weather = ReturnType<typeof usePrefs.getState>['weather'];

const rnd = (a: number, b: number) => a + Math.random() * (b - a);

/** Набор частиц: у каждой свои позиция, задержка, длительность и размер. */
function useFlakes(kind: Weather, reduce: boolean) {
  return useMemo(() => {
    if (kind === 'off' || kind === 'sunny') return [];
    const base = kind === 'rain' ? 80 : kind === 'storm' ? 110 : 60;
    const count = reduce ? Math.round(base / 3) : base;
    return Array.from({ length: count }, (_, i) => ({
      key: i,
      left: rnd(0, 100),
      delay: rnd(0, kind === 'rain' ? 1.2 : 8),
      dur: kind === 'rain' ? rnd(0.5, 1.1) : kind === 'storm' ? rnd(2.4, 4.2) : rnd(5, 11),
      size: kind === 'rain' ? rnd(10, 20) : rnd(3, 7),
      drift: kind === 'storm' ? rnd(120, 280) : kind === 'snow' ? rnd(-40, 40) : rnd(-8, 8),
      opacity: rnd(0.35, 0.9),
    }));
  }, [kind, reduce]);
}

/** Снежная шапка на значке: копится, потом съезжает вниз. Видна при снеге и вьюге. */
export function SnowCap() {
  const kind = usePrefs((s) => s.weather);
  const reduce = usePrefs((s) => s.reduceMotion);
  if (reduce || (kind !== 'snow' && kind !== 'storm')) return null;
  // Случайная задержка, чтобы шапки на значках копились и падали не разом
  const delay = -(Math.random() * 22);
  return <span className="snow-cap" style={{ animationDelay: `${delay}s` }} aria-hidden />;
}

export function WeatherLayer() {
  const kind = usePrefs((s) => s.weather);
  const reduce = usePrefs((s) => s.reduceMotion);
  const flakes = useFlakes(kind, reduce);
  if (kind === 'off') return null;
  if (kind === 'sunny') return <div className="weather weather--sunny" aria-hidden />;
  return (
    <div className={`weather weather--${kind}`} aria-hidden>
      {flakes.map((f) => (
        <span
          key={f.key}
          className="weather__drop"
          style={
            {
              left: `${f.left}%`,
              width: kind === 'rain' ? 1.5 : f.size,
              height: kind === 'rain' ? f.size : f.size,
              opacity: f.opacity,
              animationDelay: `${f.delay}s`,
              animationDuration: `${f.dur}s`,
              '--drift': `${f.drift}px`,
            } as CSSProperties
          }
        />
      ))}
    </div>
  );
}
