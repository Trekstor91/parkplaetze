// Merkt sich Orte und den letzten Plan auf dem Handy, für unterwegs ohne Netz. Beim Abmelden wird alles gelöscht.
const PREFIX = 'haltefinder.offline.';

export function remember(name, value) {
  try { localStorage.setItem(PREFIX + name, JSON.stringify({ ...value, at: Date.now() })); } catch { localStorage.removeItem(PREFIX + name); } // Speicher voll
}

export function recall(name) {
  try { return JSON.parse(localStorage.getItem(PREFIX + name)); } catch { return null; }
}

export const forget = () => ['data', 'plan'].forEach(name => localStorage.removeItem(PREFIX + name));

/** Ein Plan in speicherbarer Form: nur die gewählte Route, Zahlen gerundet. */
export function packPlan(plan, extra) {
  const route = plan.routes[plan.index], { from, to, fromName, toName, stops, kept } = plan;
  return { from, to, fromName, toName, stops, kept, ...extra, detours: [...plan.detours[plan.index] || []],
    route: { ...route, times: route.times.map(t => Math.round(t)) } };
}

export const unpackPlan = ({ route, detours, ...rest }) => ({ ...rest, routes: [route], index: 0, detours: [new Map(detours)] });
