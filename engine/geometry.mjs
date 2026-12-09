// Sweep a point along (dx,dy) against a rectangle expanded by the body's radius.
// Ties preserve both normals at a convex corner or at a seam between two walls.
const EPS = 1e-8;

export function legacyWallHit(walls, x, y, dx, dy, radius = 0) {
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

// The offset of a rectangle by a disk has four straight faces and four quarter circles.
export function wallHit(walls, x, y, dx, dy, radius = 0) {
  if (!radius) return legacyWallHit(walls, x, y, dx, dy);
  const speedSquared = dx * dx + dy * dy;
  if (speedSquared < EPS * EPS) return null;
  const minX = Math.min(x, x + dx) - radius, maxX = Math.max(x, x + dx) + radius;
  const minY = Math.min(y, y + dy) - radius, maxY = Math.max(y, y + dy) + radius;
  let best = 2, nx = 0, ny = 0, joint = false;

  function accept(t, ux, uy) {
    if (t < -EPS || t > 1 || t > best + EPS || dx * ux + dy * uy >= -EPS) return;
    if (t < best - EPS) {
      best = Math.max(0, t); nx = ux; ny = uy; joint = false;
    } else if (!joint && Math.abs(nx * uy - ny * ux) > EPS) {
      // Two distinct blocking surfaces meet at this contact, rather than a single rounded tip.
      const length = Math.hypot(nx + ux, ny + uy);
      nx = (nx + ux) / length; ny = (ny + uy) / length;
      joint = true;
    }
  }

  function corner(cx, cy, sx, sy) {
    const ox = x - cx, oy = y - cy;
    const approach = ox * dx + oy * dy;
    if (approach >= 0) return;
    const cross = ox * dy - oy * dx;
    const discriminant = speedSquared * radius * radius - cross * cross;
    // Exact tangency has no inward normal speed and does not reflect.
    if (discriminant <= speedSquared * radius * radius * Number.EPSILON * 8) return;
    const t = (-approach - Math.sqrt(discriminant)) / speedSquared;
    if (t < -EPS || t > best + EPS || t > 1) return;
    const px = ox + dx * t, py = oy + dy * t;
    if (px * sx < -EPS || py * sy < -EPS) return;
    accept(t, px / radius, py / radius);
  }

  for (const w of walls) {
    if (w.x1 > maxX || w.x2 < minX || w.y1 > maxY || w.y2 < minY) continue;
    if (Math.abs(dx) > EPS) {
      const n = -Math.sign(dx), edge = dx > 0 ? w.x1 : w.x2;
      const t = (edge + n * radius - x) / dx, yAtImpact = y + dy * t;
      if (yAtImpact >= w.y1 - EPS && yAtImpact <= w.y2 + EPS) accept(t, n, 0);
    }
    if (Math.abs(dy) > EPS) {
      const n = -Math.sign(dy), edge = dy > 0 ? w.y1 : w.y2;
      const t = (edge + n * radius - y) / dy, xAtImpact = x + dx * t;
      if (xAtImpact >= w.x1 - EPS && xAtImpact <= w.x2 + EPS) accept(t, 0, n);
    }
    corner(w.x1, w.y1, -1, -1); corner(w.x1, w.y2, -1, 1);
    corner(w.x2, w.y1, 1, -1); corner(w.x2, w.y2, 1, 1);
  }
  return best <= 1 ? { t: best, nx, ny, joint } : null;
}

export function reflectWall(vx, vy, hit) {
  if (hit.joint) return { vx: -vx, vy: -vy };
  const projection = (vx * hit.nx + vy * hit.ny) / (hit.nx * hit.nx + hit.ny * hit.ny);
  return { vx: vx - 2 * projection * hit.nx, vy: vy - 2 * projection * hit.ny };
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
