// Same server, same session and same rules as the portal: the visual editor is another way to use the same routes.
export async function api(path, data) {
  const response = await fetch('/multisite' + path, data ? {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data)
  } : {});
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(result.error || 'Service indisponible. Réessayez dans un instant.'), {status: response.status});
  return result;
}

export const requestKey = () => 'cms-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

export function readFile(file) {
  return new Promise((resolve, reject) => {
    if (file.size > 8 * 1024 * 1024) { reject(new Error('Le fichier dépasse 8 Mo.')); return; }
    const reader = new FileReader();
    reader.onload = () => resolve({type: file.type, name: file.name, data: String(reader.result).split(',')[1]});
    reader.onerror = () => reject(new Error('Lecture du fichier impossible.'));
    reader.readAsDataURL(file);
  });
}

const tz = 'Europe/Paris';
export const longDay = (iso, timeZone = tz) => new Date(iso + 'T12:00:00Z').toLocaleDateString('fr-FR', {weekday: 'long', day: 'numeric', month: 'long', timeZone});
export const pillDay = (iso, timeZone = tz) => new Date(iso + 'T12:00:00Z').toLocaleDateString('fr-FR', {weekday: 'short', day: '2-digit', month: 'short', timeZone}).replace(/\./g, '').toUpperCase();
export const shortDay = (iso, timeZone = tz) => new Date(iso + 'T12:00:00Z').toLocaleDateString('fr-FR', {weekday: 'short', day: 'numeric', month: 'short', timeZone});
export function addDays(iso, n) { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }

// « Base aérienne 126 · Ventiseri-Solenzara » → BA 126 and the city, as the app header shows it.
export function baseIdentity(site) {
  const name = site?.name || '';
  const match = /^Base aérienne\s+(\d+)\s*[·-]\s*(.+)$/.exec(name) || /^Base de recette ([AB])$/.exec(name);
  if (match && match[2]) return {number: 'BA ' + match[1], city: match[2], badge: match[1] === '126' ? 'ba126.png' : match[1] === '113' ? 'ba113.jpg' : null};
  if (site?.code === 'recette-a') return {number: 'BA 126', city: 'Ventiseri-Solenzara', badge: 'ba126.png'};
  if (site?.code === 'recette-b') return {number: 'BA 113', city: 'Saint-Dizier', badge: 'ba113.jpg'};
  return {number: name, city: '', badge: null};
}

export function expiryLabel(at) {
  if (!at) return '';
  const d = new Date(at), now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const tomorrow = new Date(now.getTime() + 86400000).toDateString() === d.toDateString();
  const time = d.toLocaleTimeString('fr-FR', {hour: '2-digit', minute: '2-digit'});
  return sameDay ? 'Expire ce soir ' + time : tomorrow ? 'Expire demain ' + time : 'Expire le ' + d.toLocaleDateString('fr-FR', {day: 'numeric', month: 'short'});
}
