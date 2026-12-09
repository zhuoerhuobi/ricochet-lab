// Sweep a point along (dx,dy) against a rectangle expanded by the body's radius.
// Ties preserve both normals at a convex corner or at a seam between two walls.
const EPS = 1e-8;

export function wallHit(walls, x, y, dx, dy, radius = 0) {
  let best = 2, nx = 0, ny = 0;
  for (const w of walls) {
    const left = w.x1 - radius, right = w.x2 + radius;
    const top = w.y1 - radius, bottom = w.y2 + radius;
    let nearX = -Infinity, farX = Infinity, nearY = -Infinity, farY = Infinity;
    if (Math.abs(dx) > EPS) {
      nearX = ((dx > 0 ? left : right) - x) / dx;
      farX = ((dx > 0 ? right : left) - x) / dx;
    } else if (x <= left || x >= right) continue;
    if (Math.abs(dy) > EPS) {
      nearY = ((dy > 0 ? top : bottom) - y) / dy;
      farY = ((dy > 0 ? bottom : top) - y) / dy;
    } else if (y <= top || y >= bottom) continue;
    const entry = Math.max(nearX, nearY), exit = Math.min(farX, farY);
    if (entry < -EPS || entry > 1 || entry > exit + EPS || entry > best + EPS) continue;
    const hitX = nearX >= nearY - EPS ? -Math.sign(dx) : 0;
    const hitY = nearY >= nearX - EPS ? -Math.sign(dy) : 0;
    if (entry < best - EPS) {
      best = Math.max(0, entry); nx = hitX; ny = hitY;
    } else {
      nx ||= hitX; ny ||= hitY;
    }
  }
  return best <= 1 ? { t: best, nx, ny } : null;
}

export function circleHit(x, y, dx, dy, cx, cy, radius) {
  const ox = x - cx, oy = y - cy;
  const c = ox * ox + oy * oy - radius * radius;
  if (c <= 0) return 0;
  const a = dx * dx + dy * dy;
  const b = ox * dx + oy * dy;
  if (a < EPS || b >= 0) return Infinity;
  const discriminant = b * b - a * c;
  if (discriminant < 0) return Infinity;
  const t = (-b - Math.sqrt(discriminant)) / a;
  return t <= 1 ? t : Infinity;
}

export function shortestAngle(angle) {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}
