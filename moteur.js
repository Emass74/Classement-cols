// Moteur du site : le même calcul que l'app Python (dossier src), dans le navigateur.
// Les cols ajoutés et les réglages des visiteurs restent dans leur navigateur.
// Tout reste à l'intérieur : seule la fonction appel est utilisée par la page.
window.appel = (() => {
'use strict';

const IGN = 'https://data.geopf.fr';
const CLE_REGLAGES = 'classement-cols:reglages-v2', CLE_COLS = 'classement-cols:cols', CLE_MASQUES = 'classement-cols:masques';

// Réglages affichés, comme dans src/interface.py.
const REGLAGES = [
  {section:'score', cle:'puissance_pente', nom:'Puissance de la pente', min:1, max:4, pas:0.1, aide:"Plus c'est élevé, plus les fortes pentes comptent."},
  {section:'score', cle:'diviseur_altitude', nom:"Diviseur d'altitude", min:1000, max:100000, pas:500, aide:"Plus c'est petit, plus l'altitude compte."},
  {section:'score', cle:'perte_tranche', nom:'Poids perdu par tranche', min:0, max:0.2, pas:0.005, unite:'%', aide:"Retiré pour chaque tranche qui sépare du sommet. 0 = même poids partout."},
  {section:'profil', cle:'pas', nom:"Longueur d'une tranche", min:20, max:1000, pas:10, unite:'m', entier:true, aide:"Plus c'est court, plus les variations de pente comptent."},
  {section:'profil', cle:'lissage', nom:'Lissage des altitudes', min:0, max:1000, pas:50, unite:'m', entier:true, aide:"Atténue les erreurs d'altitude. 0 = aucun."},
];

// ---------- Outils numériques (équivalents de numpy) ----------
const linspace = (a, b, n) => Array.from({length:n}, (_, i) => i === n - 1 && n > 1 ? b : a + (b - a) * i / Math.max(1, n - 1));

// Interpolation linéaire de points xs croissants, comme np.interp (valeurs bloquées aux extrémités).
function interp(xs, xp, fp) {
  const out = new Array(xs.length); let j = 0;
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i];
    if (x <= xp[0]) { out[i] = fp[0]; continue; }
    if (x >= xp[xp.length - 1]) { out[i] = fp[fp.length - 1]; continue; }
    while (xp[j + 1] < x) j++;
    while (j > 0 && xp[j] > x) j--;
    const w = xp[j + 1] - xp[j];
    out[i] = w ? fp[j] + (fp[j + 1] - fp[j]) * (x - xp[j]) / w : fp[j];
  }
  return out;
}
const arrondi = (x, n) => Math.round(x * 10 ** n) / 10 ** n;

// ---------- Profil et score (src/profil.py et src/calcul_score.py) ----------
function lisser(d, z, fenetre) {
  if (fenetre <= 0) return [d, z];
  const g = linspace(0, d.at(-1), Math.max(2, Math.floor(d.at(-1) / 5) + 1)), e = interp(g, d, z);
  const demi = Math.trunc(fenetre / 2 / (g[1] - g[0])), n = e.length, cumul = [0];
  for (const v of e) cumul.push(cumul.at(-1) + v);
  return [g, e.map((_, i) => { const r = Math.min(demi, i, n - 1 - i); return (cumul[i + r + 1] - cumul[i - r]) / (2 * r + 1); })];
}

function reechantillonner(d, z, pas) {
  const nombre = Math.max(1, Math.trunc(d.at(-1) / pas + 0.5)), xs = [];
  for (let k = 0; k < nombre; k++) xs.push(k * pas);
  xs.push(d.at(-1));
  return [xs, interp(xs, d, z)];
}

function detailTranches([dist, ele], {puissance_pente, diviseur_altitude, perte_tranche}) {
  const tranches = [];
  for (let i = 1; i < dist.length; i++) {
    const longueur = dist[i] - dist[i - 1], pente = (ele[i] - ele[i - 1]) / longueur * 100, altitude = (ele[i] + ele[i - 1]) / 2;
    const facteur_altitude = 1 + altitude / diviseur_altitude, poids = Math.max(0, 1 - perte_tranche / 100 * (dist.length - 1 - i));
    const base = pente > 0 ? longueur / 1000 * pente ** puissance_pente : 0;
    tranches.push({distance_km:longueur / 1000, pente, altitude, base, facteur_altitude, poids, score:base * facteur_altitude * poids});
  }
  return tranches;
}

function calculerClassement(config, cols) {
  const resultat = [], messages = [];
  for (const col of cols) {
    try {
      const profil = reechantillonner(...lisser(col.d, col.z, config.profil.lissage), config.profil.pas), tranches = detailTranches(profil, config.score);
      let denivele = 0; for (let i = 1; i < profil[1].length; i++) denivele += Math.max(0, profil[1][i] - profil[1][i - 1]);
      resultat.push({nom:col.nom, score:arrondi(tranches.reduce((s, t) => s + t.score, 0), 2), distance_km:arrondi(col.d.at(-1) / 1000, 2),
        denivele_positif_m:Math.round(denivele), pente_max_pct:arrondi(Math.max(...tranches.map(t => t.pente)), 2), altitudes:col.source, perso:!!col.perso, trace:traceValide(col.trace), profil, tranches});
    } catch (e) { messages.push(`Erreur sur ${col.nom} : ${e.message}`); }
  }
  resultat.sort((a, b) => b.score - a.score);
  if (new Set(resultat.map(c => c.altitudes)).size > 1) messages.push("Attention : les cols n'ont pas tous la même source d'altitudes, leurs scores sont moins comparables.");
  return {cols:resultat, messages};
}

// ---------- Services de l'IGN ----------
async function lireIGN(chemin, parametres) {
  const url = `${IGN}${chemin}?${new URLSearchParams(parametres)}`;
  for (let essai = 0; essai < 4; essai++) {
    let rep;
    try { rep = await fetch(url); } catch { throw new Error("l'IGN ne répond pas : vérifiez votre connexion"); }
    if (rep.status === 429) { await new Promise(r => setTimeout(r, 1000 * (essai + 1))); continue; } // Trop de demandes : on patiente.
    if (!rep.ok) throw Object.assign(new Error("l'IGN n'a pas trouvé de route entre ces points"), {code:rep.status});
    return rep.json();
  }
  throw new Error("l'IGN reçoit trop de demandes, réessayez dans un instant");
}

function distance([la1, lo1], [la2, lo2]) {
  const r = Math.PI / 180, dy = (la2 - la1) * r, dx = (lo2 - lo1) * r * Math.cos((la1 + la2) / 2 * r);
  return 6371000 * Math.hypot(dx, dy);
}

// Garde les seuls points utiles au dessin du tracé : aucun ne s'écarte de plus de « tolerance » mètres (Douglas-Peucker).
function simplifierTrace(points, tolerance = 10) {
  const k = 6371000 * Math.PI / 180, kx = k * Math.cos(points[0][0] * Math.PI / 180), q = points.map(([la, lo]) => [lo * kx, la * k]);
  const garder = new Set([0, points.length - 1]), pile = [[0, points.length - 1]];
  while (pile.length) {
    const [i, j] = pile.pop(), dx = q[j][0] - q[i][0], dy = q[j][1] - q[i][1], l2 = Math.max(dx * dx + dy * dy, 1e-9);
    let pire = tolerance, choix = 0;
    for (let n = i + 1; n < j; n++) {
      const px = q[n][0] - q[i][0], py = q[n][1] - q[i][1], t = Math.min(1, Math.max(0, (px * dx + py * dy) / l2)), e = Math.hypot(px - t * dx, py - t * dy);
      if (e > pire) { pire = e; choix = n; }
    }
    if (choix) { garder.add(choix); pile.push([i, choix], [choix, j]); }
  }
  return [...garder].sort((a, b) => a - b).map(i => [arrondi(points[i][0], 5), arrondi(points[i][1], 5)]);
}
// Les cols ajoutés avant la carte n'ont pas de tracé : ils restent classés, mais absents de la carte.
const traceValide = t => Array.isArray(t) && t.length > 1 && t.every(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])) ? t : null;

const simplifier = nom => nom.toLowerCase().normalize('NFD').replace(/[^\p{L}\p{N}]/gu, '');

async function chercherLieux(texte, presDe) {
  texte = String(texte).trim().slice(0, 100);
  if (texte.length < 3) return [];
  const parametres = {q:texte, index:'poi,address', limit:20};
  if (presDe) Object.assign(parametres, {lat:presDe.lat, lon:presDe.lon});
  const reponse = await lireIGN('/geocodage/search', parametres), lieux = [], autres = [], premier = v => (Array.isArray(v) ? v[0] : v) || '';
  for (const r of reponse.features || []) {
    const infos = r.properties, categories = infos.category || [];
    if (categories.includes('administratif')) continue; // Le centre d'une commune tombe souvent loin du village.
    const [lon, lat] = r.geometry.coordinates;
    const precision = [premier(infos.city), premier(infos.postcode), categories[0]].filter(Boolean).join(' · ');
    (categories.some(c => c === 'col' || c === 'lieu-dit habité') ? lieux : autres).push({nom:premier(infos.toponym) || infos.label || '', precision, lat, lon});
  }
  const cible = simplifier(texte), ordre = l => [simplifier(l.nom) !== cible ? 1 : 0, presDe ? distance([presDe.lat, presDe.lon], [l.lat, l.lon]) : 0];
  const trier = a => a.sort((x, y) => { const [p, q] = [ordre(x), ordre(y)]; return p[0] - q[0] || p[1] - q[1]; });
  return [...trier(lieux), ...trier(autres)].slice(0, 12);
}

// ---------- Altitudes de la route d'après la BD TOPO (src/bdtopo.py) ----------
const NATURES_EXCLUES = new Set(['Sentier', 'Chemin', 'Escalier']);

async function telechargerZone(lat, lon) {
  const m = 0.0006, troncons = [];
  for (;;) {
    const page = (await lireIGN('/wfs/ows', {SERVICE:'WFS', VERSION:'2.0.0', REQUEST:'GetFeature', TYPENAMES:'BDTOPO_V3:troncon_de_route', OUTPUTFORMAT:'application/json', SRSNAME:'EPSG:4326', COUNT:1000, STARTINDEX:troncons.length,
      BBOX:`${(Math.min(...lat) - m).toFixed(6)},${(Math.min(...lon) - m).toFixed(6)},${(Math.max(...lat) + m).toFixed(6)},${(Math.max(...lon) + m).toFixed(6)},urn:ogc:def:crs:EPSG::4326`})).features;
    troncons.push(...page);
    if (page.length < 1000) return troncons;
  }
}

async function altitudesRoute(d, latitudes, longitudes, ecartMax = 20, sautMax = 3) {
  const g = linspace(0, d.at(-1), Math.max(2, Math.round(d.at(-1) / 10) + 1)), lat = interp(g, d, latitudes), lon = interp(g, d, longitudes);
  const lat0 = lat.reduce((s, v) => s + v, 0) / lat.length, lon0 = lon.reduce((s, v) => s + v, 0) / lon.length, k = 6371000 * Math.PI / 180, kx = k * Math.cos(lat0 * Math.PI / 180);

  // Téléchargement par morceaux de 2 km, trois à la fois.
  const morceaux = []; for (let i = 0; i < g.length; i += 200) morceaux.push(i);
  const zones = new Array(morceaux.length); let suivant = 0;
  await Promise.all([0, 1, 2].map(async () => { while (suivant < morceaux.length) { const n = suivant++, i = morceaux[n]; zones[n] = await telechargerZone(lat.slice(i, i + 200), lon.slice(i, i + 200)); } }));
  const vus = new Set(), segments = [];
  for (const t of zones.flat()) {
    if (vus.has(t.id) || NATURES_EXCLUES.has(t.properties.nature)) continue;
    vus.add(t.id);
    const tunnel = String(t.properties.position_par_rapport_au_sol).startsWith('-'), c = t.geometry.coordinates;
    for (let i = 1; i < c.length; i++) {
      const [a, b] = [c[i - 1], c[i]];
      if (a.length < 3 || b.length < 3 || Math.min(a[2], b[2]) < -100) continue; // Altitude inconnue.
      segments.push({ax:(a[0] - lon0) * kx, ay:(a[1] - lat0) * k, az:a[2], bx:(b[0] - lon0) * kx, by:(b[1] - lat0) * k, bz:b[2], tunnel});
    }
  }

  // Les segments sont rangés par cases de 50 m pour ne tester que les plus proches.
  const CASE = 50, cases = new Map(), cle = (i, j) => i * 100003 + j;
  for (const s of segments) {
    for (let i = Math.floor(Math.min(s.ax, s.bx) / CASE); i <= Math.floor(Math.max(s.ax, s.bx) / CASE); i++)
      for (let j = Math.floor(Math.min(s.ay, s.by) / CASE); j <= Math.floor(Math.max(s.ay, s.by) / CASE); j++) {
        const c = cle(i, j); if (!cases.has(c)) cases.set(c, []); cases.get(c).push(s);
      }
  }
  const x = lon.map(v => (v - lon0) * kx), y = lat.map(v => (v - lat0) * k), n = g.length;
  const z = new Array(n).fill(NaN), enTunnel = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    const hx = i === 0 ? x[1] - x[0] : i === n - 1 ? x[n - 1] - x[n - 2] : (x[i + 1] - x[i - 1]) / 2;
    const hy = i === 0 ? y[1] - y[0] : i === n - 1 ? y[n - 1] - y[n - 2] : (y[i + 1] - y[i - 1]) / 2, hn = Math.hypot(hx, hy) + 1e-9;
    const ci = Math.floor(x[i] / CASE), cj = Math.floor(y[i] / CASE);
    let meilleur = Infinity, choix = null, t0 = 0, ecart0 = 0;
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (const s of cases.get(cle(ci + di, cj + dj)) || []) {
      const dx = s.bx - s.ax, dy = s.by - s.ay, l2 = Math.max(dx * dx + dy * dy, 1e-9);
      const t = Math.min(1, Math.max(0, ((x[i] - s.ax) * dx + (y[i] - s.ay) * dy) / l2)), ecart = Math.hypot(x[i] - s.ax - t * dx, y[i] - s.ay - t * dy);
      // Pénalise les routes qui croisent le parcours au lieu de le suivre.
      const note = ecart + 20 * (1 - Math.abs(hx * dx + hy * dy) / (hn * Math.sqrt(l2)));
      if (note < meilleur) { meilleur = note; choix = s; t0 = t; ecart0 = ecart; }
    }
    if (choix && ecart0 <= ecartMax) { z[i] = choix.az + t0 * (choix.bz - choix.az); enTunnel[i] = choix.tunnel; }
  }

  let trous = 0, serie = 0, plusLongue = 0;
  for (const v of z) { if (Number.isNaN(v)) { trous++; serie++; plusLongue = Math.max(plusLongue, serie); } else serie = 0; }
  if (1 - trous / n < 0.95 || plusLongue * 10 > 500) throw new Error(`seulement ${Math.round((1 - trous / n) * 100)} % du parcours retrouvé sur les routes de l'IGN`);

  // Tunnels, trous et sauts sont remplacés par une pente régulière entre points fiables.
  const garder = ok => { const gx = [], gz = []; for (let i = 0; i < n; i++) if (ok[i]) { gx.push(g[i]); gz.push(zc[i]); } return interp(g, gx, gz); };
  let zc = z; zc = garder(z.map((v, i) => !Number.isNaN(v) && !enTunnel[i]));
  if (sautMax > 0) {
    const demi = Math.max(1, Math.round(50 / (g[1] - g[0])));
    const mediane = zc.map((_, i) => { const r = Math.min(demi, i, n - 1 - i), f = zc.slice(i - r, i + r + 1).sort((a, b) => a - b), m = f.length >> 1; return f.length % 2 ? f[m] : (f[m - 1] + f[m]) / 2; });
    zc = garder(zc.map((v, i) => Math.abs(v - mediane[i]) <= sautMax));
  }
  return [g, zc];
}

// ---------- Itinéraire d'un nouveau col (src/itineraire.py) ----------
async function demanderRoute(points, mode) {
  const textes = points.map(([la, lo]) => `${lo.toFixed(6)},${la.toFixed(6)}`);
  const parametres = {optimization:'shortest', start:textes[0], end:textes.at(-1), geometryFormat:'geojson', getSteps:'false', ...mode};
  if (textes.length > 2) parametres.intermediates = textes.slice(1, -1).join('|');
  const r = await lireIGN('/navigation/itineraire', parametres);
  const atteints = [r.start, ...r.portions.map(p => p.end)].map(t => t.split(',').map(Number));
  return {route:r.geometry.coordinates, ecarts:points.map((p, i) => distance(p, [atteints[i][1], atteints[i][0]]))};
}

// Certaines montées, comme le col de la Loze, sont goudronnées mais fermées aux voitures.
async function trouverRoute(points) {
  let voiture = null, erreur = null;
  try { voiture = await demanderRoute(points, {resource:'bdtopo-osrm', profile:'car'}); if (Math.max(...voiture.ecarts) <= 50) return {...voiture, parVelo:false}; }
  catch (e) { erreur = e; }
  const interdictions = ['sentier', 'chemin', 'route_empierree'].map(v => JSON.stringify({constraintType:'banned', key:'nature', operator:'=', value:v})).join('|');
  let velo;
  try { velo = await demanderRoute(points, {resource:'bdtopo-pgr', profile:'pedestrian', constraints:interdictions}); }
  catch (e) { if (!voiture) throw erreur; return {...voiture, parVelo:false}; }
  if (!voiture || Math.max(...velo.ecarts) < Math.max(...voiture.ecarts) - 25) return {...velo, parVelo:true};
  return {...voiture, parVelo:false};
}

// ---------- Lecture d'un fichier GPX ----------
function lireGPX(texte) {
  const xml = new DOMParser().parseFromString(texte, 'application/xml');
  if (xml.getElementsByTagName('parsererror').length) throw new Error('fichier GPX illisible');
  let noeuds = [...xml.getElementsByTagName('trkpt')];
  if (!noeuds.length) noeuds = [...xml.getElementsByTagName('rtept')];
  const points = noeuds.map(n => [parseFloat(n.getAttribute('lat')), parseFloat(n.getAttribute('lon'))])
    .filter(([la, lo]) => Number.isFinite(la) && Number.isFinite(lo));
  if (points.length < 2) throw new Error('aucun tracé trouvé dans ce fichier GPX');
  return points;
}

// Distance en mètres entre un point [lat, lon] et un tracé.
function ecartAuTrace([la, lo], trace) {
  const k = 6371000 * Math.PI / 180, kx = k * Math.cos(la * Math.PI / 180);
  let min = Infinity;
  for (let i = 1; i < trace.length; i++) {
    const ax = (trace[i - 1][1] - lo) * kx, ay = (trace[i - 1][0] - la) * k;
    const dx = (trace[i][1] - lo) * kx - ax, dy = (trace[i][0] - la) * k - ay;
    const t = Math.min(1, Math.max(0, -(ax * dx + ay * dy) / Math.max(dx * dx + dy * dy, 1e-9)));
    min = Math.min(min, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return min;
}

// Trace la route avec l'IGN en passant par 12 points du GPX.
// Si l'IGN échoue ou s'écarte du GPX, on garde le tracé du fichier.
async function routeDepuisGPX(points) {
  const d = [0];
  for (let i = 1; i < points.length; i++) d.push(d[i - 1] + distance(points[i - 1], points[i]));
  const total = d.at(-1);
  if (total > 150000) throw new Error(`le tracé fait ${Math.round(total / 1000)} km (150 km au maximum)`);
  if (total < 100) throw new Error('le tracé est trop court');
  const etapes = linspace(0, total, 12).map(x => points[d.findIndex(v => v >= x)]);
  try {
    const r = await trouverRoute(etapes), ign = r.route.map(([lo, la]) => [la, lo]);
    let longueur = 0;
    for (let i = 1; i < ign.length; i++) longueur += distance(ign[i - 1], ign[i]);
    const pas = Math.max(1, Math.floor(points.length / 300));
    const fidele = points.every((p, i) => i % pas || ecartAuTrace(p, ign) <= 40);
    if (fidele && Math.abs(longueur - total) <= 0.05 * total) return r;
  } catch { /* on garde le tracé du GPX */ }
  return {route:points.map(([la, lo]) => [lo, la]), ecarts:[], parVelo:false,
    note:"La route de l'IGN ne suit pas bien votre fichier : le tracé GPX a été utilisé."};
}

const itineraires = new Map(); // Évite de tout recalculer au moment d'ajouter le col.

async function tracerItineraire(liste, gpx) {
  let points, cle;
  if (gpx) {
    points = lireGPX(gpx); cle = gpx;
  } else {
    if (!Array.isArray(liste) || liste.length < 2 || liste.length > 12) throw new Error('il faut entre 2 et 12 points');
    points = liste.map(p => [Number(p.lat), Number(p.lon)]); cle = JSON.stringify(points);
  }
  if (itineraires.has(cle)) return itineraires.get(cle);
  const {route, ecarts, parVelo, note} = gpx ? await routeDepuisGPX(points) : await trouverRoute(points);
  if (!gpx) ecarts.forEach((e, i) => { if (e > 500) throw new Error(`${i === 0 ? 'le départ' : i === points.length - 1 ? 'le sommet' : 'une étape'} est à ${Math.round(e)} m de la route ou piste goudronnée la plus proche connue de l'IGN (France uniquement)`); });

  const d = [], lat = [], lon = [];
  for (const [lo, la] of route) {
    if (d.length) { const e = distance([lat.at(-1), lon.at(-1)], [la, lo]); if (!e) continue; d.push(d.at(-1) + e); } else d.push(0);
    lat.push(la); lon.push(lo);
  }
  if (d.length < 2) throw new Error('pas assez de points');
  if (d.at(-1) > 150000) throw new Error(`la route fait ${Math.round(d.at(-1) / 1000)} km : vérifiez que le départ et le sommet sont dans la bonne région`);
  let g, z;
  try { [g, z] = await altitudesRoute(d, lat, lon); } catch (e) { throw new Error(`altitudes de la route indisponibles : ${e.message}`); }

  let montee = 0, descente = 0; for (let i = 1; i < z.length; i++) { const v = z[i] - z[i - 1]; v > 0 ? montee += v : descente -= v; }
  const haut = Math.max(...z), avertissements = note ? [note] : [];
  if (z.at(-1) < z[0]) avertissements.push("L'arrivée est plus basse que le départ : sont-ils inversés ?");
  else if (haut - z.at(-1) > 20) avertissements.push(`La route monte ${Math.round(haut - z.at(-1))} m plus haut que l'arrivée.`);
  if (descente > 100) avertissements.push(`La route descend de ${Math.round(descente)} m au total : vérifiez le départ et le trajet.`);
  const ez = interp(d, g, z), resultat = {trace:d.map((_, i) => [lat[i], lon[i], ez[i]]), distance_km:d.at(-1) / 1000, denivele_m:montee,
    altitude_depart:z[0], altitude_arrivee:z.at(-1), avertissements, par_velo:parVelo, col:{L:g.at(-1), z:z.map(v => arrondi(v, 2)), trace:simplifierTrace(lat.map((v, i) => [v, lon[i]]))}};
  itineraires.set(cle, resultat);
  return resultat;
}

// ---------- Données : classement publié et ajouts du visiteur ----------
function lireLocal(cle, defaut) { try { return JSON.parse(localStorage.getItem(cle)) ?? defaut; } catch { return defaut; } }
function ecrireLocal(cle, valeur) {
  try { localStorage.setItem(cle, JSON.stringify(valeur)); }
  catch { throw new Error("votre navigateur n'a plus de place pour enregistrer"); }
}
const developper = (col, perso) => ({...col, perso, d:col.d || linspace(0, col.L, col.z.length)});

function verifierDonnees() {
  if (!window.DONNEES) throw new Error('Classement introuvable : le fichier donnees.js manque.');
}

// Cols ajoutés dans ce navigateur. Un col publié depuis sous le même nom remplace le sien.
function mesCols() {
  const publies = new Set(DONNEES.cols.map(c => c.nom.toLowerCase())), miens = lireLocal(CLE_COLS, []);
  const valides = Array.isArray(miens) ? miens.filter(c => c && typeof c.nom === 'string' && Array.isArray(c.z) && c.z.length > 1 && !publies.has(c.nom.toLowerCase())) : [];
  if (Array.isArray(miens) && valides.length !== miens.length) ecrireLocal(CLE_COLS, valides);
  return valides;
}

const masques = () => { const m = lireLocal(CLE_MASQUES, []); return new Set(Array.isArray(m) ? m : []); };

function tousLesCols({avecMasques = false} = {}) {
  verifierDonnees();
  const caches = masques();
  return [...DONNEES.cols.filter(c => avecMasques || !caches.has(c.nom)).map(c => developper(c, false)), ...mesCols().map(c => developper(c, true))];
}

// Fichier donnees.js du classement tel qu'il est affiché : à déposer sur GitHub pour mettre le site à jour.
function exporter(config) {
  const caches = masques(), cols = [...DONNEES.cols.filter(c => !caches.has(c.nom)), ...mesCols()].map(({nom, source, L, d, z, trace}) => ({nom, source, ...(d ? {d} : {L}), z, ...(traceValide(trace) ? {trace} : {})}));
  const donnees = {date:new Date().toISOString().slice(0, 10), config:{score:config.score, profil:config.profil}, cols};
  return `// Classement publié sur le site. Créé avec le bouton « Télécharger pour publier ».\nwindow.DONNEES = ${JSON.stringify(donnees)};\n`;
}

const copie = v => JSON.parse(JSON.stringify(v));

// Réglages d'origine. Un donnees.js créé avant le poids par tranche reçoit 50 m de lissage et 0,025 % par tranche.
function reglagesOrigine() {
  const config = copie(DONNEES.config);
  if (config.score.perte_tranche === undefined) { config.score.perte_tranche = 0.025; config.profil.lissage = 50; }
  delete config.score.coeff_depart;
  return config;
}

// Les réglages enregistrés du visiteur, sinon ceux de l'auteur ; une valeur invalide reprend celle de l'auteur.
function reglagesDuVisiteur() {
  verifierDonnees();
  const config = reglagesOrigine(), miens = lireLocal(CLE_REGLAGES, {});
  for (const r of REGLAGES) { const v = miens?.[r.section]?.[r.cle]; if (typeof v === 'number' && v >= r.min && v <= r.max) config[r.section][r.cle] = v; }
  return config;
}

function appliquer(valeurs) {
  verifierDonnees();
  const config = reglagesOrigine();
  for (const r of REGLAGES) {
    const v = valeurs?.[r.section]?.[r.cle];
    if (v === undefined) continue;
    if (typeof v !== 'number' || !(v >= r.min && v <= r.max)) throw new Error(`valeur incorrecte pour « ${r.nom} »`);
    config[r.section][r.cle] = r.entier ? Math.round(v) : v;
  }
  return config;
}

function classer(config) { return {...calculerClassement(config, tousLesCols()), score:config.score, pas:config.profil.pas, masques:masques().size}; }

// Remplace les appels au programme Python de l'app : mêmes adresses, mêmes réponses.
async function appel(url, corps = {}) {
  switch (url) {
    case '/api/reglages': return {reglages:REGLAGES, valeurs:reglagesDuVisiteur(), origine:reglagesOrigine()};
    case '/api/classement': return classer(appliquer(corps.valeurs));
    case '/api/enregistrer': { const config = appliquer(corps.valeurs); ecrireLocal(CLE_REGLAGES, {score:config.score, profil:config.profil}); return classer(config); }
    case '/api/lieux': return {lieux:await chercherLieux(corps.texte, corps.pres_de)};
    case '/api/itineraire': { const r = await tracerItineraire(corps.points, corps.gpx); const {col, ...reste} = r; return reste; }
    case '/api/ajouter': {
      const nom = String(corps.nom || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 100);
      if (!nom) throw new Error('donnez un nom au col');
      if (tousLesCols({avecMasques:true}).some(c => c.nom.toLowerCase() === nom.toLowerCase())) throw new Error(`le col « ${nom} » existe déjà, choisissez un autre nom`);
      const {col} = await tracerItineraire(corps.points, corps.gpx);
      ecrireLocal(CLE_COLS, [...lireLocal(CLE_COLS, []), {nom, source:'bdtopo', ...col}]);
      return {nom};
    }
    case '/api/supprimer': {
      const miens = mesCols();
      if (miens.some(c => c.nom === corps.nom)) ecrireLocal(CLE_COLS, miens.filter(c => c.nom !== corps.nom));
      else if (DONNEES.cols.some(c => c.nom === corps.nom)) ecrireLocal(CLE_MASQUES, [...masques(), corps.nom]); // Un col publié est seulement masqué.
      else throw new Error("ce col n'existe pas ou a déjà été retiré");
      return {supprime:corps.nom};
    }
    case '/api/afficher-masques': ecrireLocal(CLE_MASQUES, []); return {};
    case '/api/exporter': return {contenu:exporter(appliquer(corps.valeurs))};
  }
  throw new Error('action inconnue');
}

return appel;
})();
