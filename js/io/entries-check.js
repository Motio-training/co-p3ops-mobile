// Contrôle strict du fichier d'inscription d'une course au score, en .xlsx ou CSV :
//  - FG1 : Nom, Prenom, Section, 1re balise, Puce ;
//  - FG2 : Nom, Prenom, Section, Circuit (1 à 5, ou ses balises « 34-43-45 »), Puce.
// Le fichier n'est enregistré que s'il ne contient aucune erreur : sinon, la liste des cases à corriger
// est affichée, l'utilisateur corrige le fichier puis le réimporte.
import { norm } from '../core/util.js';
import { guessMapping } from './csv.js';

export const SCORE_COLUMNS = [
  { key: 'lastName', label: 'Nom' },
  { key: 'firstName', label: 'Prénom' },
  { key: 'section', label: 'Section' },
  { key: 'firstControl', label: '1re balise' },
  { key: 'card', label: 'Puce' },
];

export const FG2_COLUMNS = SCORE_COLUMNS.map((c) => (c.key === 'firstControl' ? { key: 'circuit', label: 'Circuit' } : c));

const MAX_CARD = 16777215; // plus grand numéro de puce SportIdent
const MAX_CODE = 1023; // plus grand numéro de balise SportIdent

const clean = (v) => String(v ?? '').replace(/[  ]/g, ' ').trim();

/**
 * csv : résultat de parseCsv. Renvoie { errors, warnings, entries, named, nameless, sections }.
 * Chaque erreur : { line, column, value, message }.
 */
export function checkScoreFile(csv) {
  const errors = [];
  const warnings = [];
  const entries = [];
  const map = guessMapping(csv.headers, csv.rows, { score: true });
  // Fichier FG2 : colonne « Circuit » remplie (et pas de colonne « 1re balise » remplie)
  const filled = (k) => map[k] >= 0 && csv.rows.some((r) => clean(r[map[k]]));
  const kind = map.circuit >= 0 && (!(map.firstControl >= 0) || (filled('circuit') && !filled('firstControl'))) ? 'fg2' : 'fg1';
  const columns = kind === 'fg2' ? FG2_COLUMNS : SCORE_COLUMNS;
  const missingCols = columns.filter((c) => !(map[c.key] >= 0));
  if (missingCols.length) {
    for (const c of missingCols) {
      errors.push({
        line: 1,
        column: c.label,
        value: '',
        message: `Colonne « ${c.label} » introuvable. Utilisez le « Fichier d'inscription CO » FG1 (colonnes Nom, Prenom, Section, 1re balise, Puce) ou FG2 (Nom, Prenom, Section, Circuit, Puce).`,
      });
    }
    return { errors, warnings, entries, named: [], nameless: [], sections: [], map, kind };
  }

  const seenCard = new Map(); // "puce|1re balise" → ligne
  const seenPerson = new Map(); // "nom|prénom|section" → ligne
  csv.rows.forEach((row, i) => {
    const line = csv.lines?.[i] ?? i + 2;
    const get = (k) => clean(row[map[k]]);
    const lastName = get('lastName');
    const firstName = get('firstName');
    const section = get('section');
    const firstText = kind === 'fg1' ? get('firstControl') : '';
    const circuitText = kind === 'fg2' ? get('circuit') : '';
    const cardText = get('card').replace(/\s/g, '');
    const err = (column, value, message) => errors.push({ line, column, value, message });
    const rowErrors = errors.length;

    // Puce : obligatoire, chiffres uniquement
    let card = null;
    if (!cardText) err('Puce', '', 'Numéro de puce manquant.');
    else if (!/^\d+$/.test(cardText)) err('Puce', cardText, "Le numéro de puce ne doit contenir que des chiffres.");
    else if (Number(cardText) < 1 || Number(cardText) > MAX_CARD) err('Puce', cardText, "Ce numéro de puce n'existe pas.");
    else card = Number(cardText);

    // FG2 : circuit attribué obligatoire (numéro, ou balises du circuit séparées par des tirets)
    let circuit = null;
    if (kind === 'fg2') {
      const codes = circuitText.split(/[\s,;\-–/]+/).filter(Boolean);
      if (!circuitText) err('Circuit', '', 'Circuit manquant (numéro du circuit attribué, ex. : 3).');
      else if (/^\d+$/.test(circuitText) && Number(circuitText) >= 1 && Number(circuitText) <= 99) circuit = Number(circuitText);
      else if (codes.length >= 2 && codes.every((x) => /^\d+$/.test(x) && Number(x) >= 1 && Number(x) <= MAX_CODE)) circuit = codes.join('-');
      else err('Circuit', circuitText, 'Le circuit doit être un numéro (ex. : 3) ou ses balises (ex. : 34-43-45).');
    }

    // FG1 : 1re balise obligatoire, numéro de balise
    let firstControl = null;
    if (kind === 'fg2') firstControl = null;
    else if (!firstText) err('1re balise', '', '1re balise manquante.');
    else if (!/^\d+$/.test(firstText)) err('1re balise', firstText, 'La 1re balise doit être un numéro (chiffres uniquement).');
    else if (Number(firstText) < 1 || Number(firstText) > MAX_CODE) err('1re balise', firstText, `Numéro de balise impossible (1 à ${MAX_CODE}).`);
    else firstControl = Number(firstText);

    // Nom, prénom, section : tous les trois, ou aucun (puce sans nom, à compléter à la lecture)
    if (lastName || firstName || section) {
      if (!lastName) err('Nom', '', 'Nom manquant (prénom ou section renseigné).');
      if (!firstName) err('Prénom', '', 'Prénom manquant (nom ou section renseigné).');
      if (!section) err('Section', '', 'Section manquante.');
      if (/\d/.test(lastName)) err('Nom', lastName, 'Le nom contient des chiffres : colonnes décalées ?');
      if (/\d/.test(firstName)) err('Prénom', firstName, 'Le prénom contient des chiffres : colonnes décalées ?');
      if (section.length > 40) err('Section', section, 'Section trop longue (40 caractères au plus).');
    }

    if (card != null && (firstControl != null || circuit != null)) {
      const k = kind === 'fg2' ? `${card}|c${circuit}` : `${card}|${firstControl}`;
      const what = kind === 'fg2' ? `le circuit ${circuit}` : `la 1re balise ${firstControl}`;
      if (seenCard.has(k)) err('Puce', cardText, `Puce ${card} avec ${what} déjà présente ligne ${seenCard.get(k)}.`);
      else seenCard.set(k, line);
    }
    if (lastName && firstName) {
      const k = `${norm(lastName)}|${norm(firstName)}|${norm(section)}`;
      if (seenPerson.has(k)) warnings.push({ line, column: 'Nom', value: `${lastName} ${firstName}`, message: `Même nom, prénom et section que la ligne ${seenPerson.get(k)}.` });
      else seenPerson.set(k, line);
    }
    if (errors.length === rowErrors) entries.push({ line, lastName, firstName, section, firstControl, circuit, card });
  });

  if (!csv.rows.length) errors.push({ line: 2, column: '', value: '', message: 'Le fichier ne contient aucune ligne.' });

  const named = entries.filter((e) => e.lastName);
  const nameless = entries.filter((e) => !e.lastName);
  const bySection = new Map();
  for (const e of named) bySection.set(e.section, (bySection.get(e.section) || 0) + 1);
  const sections = [...bySection].sort((a, b) => a[0].localeCompare(b[0], 'fr', { numeric: true }));
  return { errors, warnings, entries, named, nameless, sections, map, kind };
}
