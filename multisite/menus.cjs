// A menu as the app shows it: starter, main course and dessert (one dish per line), each dish with optional
// nutrition values estimated by Gemini (calories, proteins, carbohydrates). The plain text `meal` stays as a fallback.
const {fail} = require('./store.cjs');

const parts = ['entree', 'plat', 'dessert'];
const short = (v, max) => typeof v === 'string' && v.length <= max ? v.trim() : '';

function dishes(text) {
  return text.split('\n').map(line => line.trim()).filter(Boolean);
}

// Accepts {entree, plat, dessert, nutrition: {entree: [{nom, nutrition: {calories, proteines, glucides}}], …}}.
function courses(input) {
  if (!input || typeof input !== 'object') return null;
  const out = {nutrition: {}};
  for (const part of parts) {
    const value = input[part];
    if (value != null && (typeof value !== 'string' || value.length > 2000)) fail(400, 'Menu invalide.');
    out[part] = value ? dishes(value).join('\n') : '';
    // Gemini sometimes returns one flat list for the whole day: each dish is then matched to its course by name.
    const list = Array.isArray(input.nutrition) ? input.nutrition : input.nutrition?.[part] ?? input[part + '_nutrition'];
    if (list != null && !Array.isArray(list)) fail(400, 'Valeurs nutritionnelles invalides.');
    const names = dishes(out[part]);
    out.nutrition[part] = (list || []).slice(0, 60).map(item => ({
      nom: short(item?.nom, 200),
      nutrition: {calories: short(item?.nutrition?.calories, 24), proteines: short(item?.nutrition?.proteines, 24), glucides: short(item?.nutrition?.glucides, 24)}
    })).filter(item => item.nom && names.includes(item.nom) && (item.nutrition.calories || item.nutrition.proteines || item.nutrition.glucides)).slice(0, 20);
  }
  if (!out.entree && !out.plat && !out.dessert) fail(400, 'Le menu est vide.');
  return out;
}

const meal = c => parts.map(p => c[p]).filter(Boolean).join('\n');

// A menu sent either structured or as plain text: always returns the text and, when present, the structure.
function read(body) {
  const structured = body.courses ? courses(body.courses) : null;
  const text = structured ? meal(structured) : typeof body.meal === 'string' ? body.meal.trim() : '';
  if (!text || text.length > 4000) fail(400, 'Menu invalide.');
  return {meal: text, courses: structured};
}

const parse = v => typeof v === 'string' ? JSON.parse(v) : v;

module.exports = {courses, read, meal, parse, parts};
