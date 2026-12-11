import { useEffect, useRef } from 'react';
import { BASE_RULES, HEADINGS } from '@ricochet/engine';
import { tankArt } from './art';

export function TankPreviewCanvas({
  color = 0,
  level = 1,
  label = '主战坦克',
}: {
  color?: number;
  level?: number;
  label?: string;
}) {
  const element = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = element.current!,
      ctx = canvas.getContext('2d')!;
    function draw() {
      const w = canvas.clientWidth,
        h = canvas.clientHeight,
        dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (!w || !h) return;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      const scale = Math.min(w / 43, h / 36) * dpr;
      ctx.setTransform(scale, 0, 0, scale, w * dpr * 0.48, h * dpr * 0.55);
      tankArt(
        ctx,
        {
          id: ((color % 6) + 6) % 6,
          x: 0,
          y: 0,
          heading: -HEADINGS / 12,
          distance: 0,
          cooldown: 0,
          level,
          alive: true,
        },
        BASE_RULES,
      );
    }
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    draw();
    return () => observer.disconnect();
  }, [color, level]);
  return <canvas className="tank-preview" ref={element} role="img" aria-label={label} />;
}
