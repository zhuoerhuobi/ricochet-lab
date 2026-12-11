export type Drive = { move: number; turn: number; fire: boolean };
export const idle: Drive = { move: 0, turn: 0, fire: false };
export function joystickVector(x: number, y: number, radius: number, deadzone = 0.16) {
  const length = Math.hypot(x, y);
  if (radius <= 0 || length <= radius * deadzone) return { move: 0, turn: 0 };
  const power = (Math.min(1, length / radius) - deadzone) / (1 - deadzone);
  const axis = (n: number) => Math.round((n / length) * power * 100) / 100 || 0;
  return { move: axis(-y), turn: axis(x) };
}
