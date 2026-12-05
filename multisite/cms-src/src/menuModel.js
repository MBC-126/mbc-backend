// A menu as the app shows it: starter, main course, dessert, one dish per line, nutrition per dish.
export const parts = [['entree', 'Entrée', 'bg-[#fef3c7]'], ['plat', 'Plat', 'bg-[#fecaca]'], ['dessert', 'Dessert', 'bg-[#ddd6fe]']];

const lines = text => String(text || '').split('\n').map(l => l.trim()).filter(Boolean);

// Published menu (courses, or plain text for older menus) → editable lists of dishes.
export function toEditable(menu) {
  const out = {entree: [], plat: [], dessert: []};
  if (menu?.courses) {
    for (const [part] of parts) out[part] = lines(menu.courses[part]).map(nom => {
      const n = menu.courses.nutrition?.[part]?.find(d => d.nom === nom)?.nutrition || {};
      return {nom, calories: n.calories || '', proteines: n.proteines || '', glucides: n.glucides || ''};
    });
  } else if (menu?.meal) out.plat = lines(menu.meal).map(nom => ({nom, calories: '', proteines: '', glucides: ''}));
  return out;
}

// Editable lists → the structure the server stores.
export function fromEditable(edit) {
  const courses = {nutrition: {}};
  for (const [part] of parts) {
    const dishes = (edit[part] || []).filter(d => d.nom.trim());
    courses[part] = dishes.map(d => d.nom.trim()).join('\n');
    courses.nutrition[part] = dishes.filter(d => d.calories || d.proteines || d.glucides)
      .map(d => ({nom: d.nom.trim(), nutrition: {calories: d.calories.trim(), proteines: d.proteines.trim(), glucides: d.glucides.trim()}}));
  }
  return courses;
}

export const isEmpty = edit => !parts.some(([part]) => (edit?.[part] || []).some(d => d.nom.trim()));
export const hasNutrition = edit => parts.some(([part]) => (edit?.[part] || []).some(d => d.calories || d.proteines || d.glucides));
export const blankDish = () => ({nom: '', calories: '', proteines: '', glucides: ''});
