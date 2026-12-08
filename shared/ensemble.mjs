// Mode « Ensemble » (Soul Link à trois, coopératif) : le protocole réseau, le délai de l'Appel à un ami, les badges.
// Voir le plan du mode Ensemble (dépôt de la ROM) pour les règles, CONTRAT-ZONE.md pour la zone partagée avec la ROM.
// La partie navigateur est web/lib/ensemble.mjs (un concentrateur par liaison de la partie), l'interface web/views/ensemble.mjs.
//
// Ce module n'a pas de navigateur : validation des messages (ils viennent du réseau), horloge du délai, calcul des badges.
// Les messages voyagent comme ceux de « jouer ensemble » (shared/together.mjs) : messages de présence du canal (`from`
// ajouté par le canal, jamais falsifiable), { t: 'ens', op, … }. Les versions sans Ensemble les ignorent.
//
//   pos     { v, m, x, z, h, d, s, g }    ma position : carte, case x et z, hauteur, direction, état de l'avatar, sexe
//   pos-x   { v }                          je ne suis plus sur la carte (combat, hors carte)
//   bdg     { v, b, l }                    mes badges : b = Johto (bits 0–7) | Kanto (bits 8–15), l = Ligue (0/1)
//   st      { v, c, p }                    mon état : c 0 libre, 1 combat sauvage, 2 combat de dresseur ; p 1 = un prêt en cours
//   c-ask   { id, to }                     (appelant) j'ai besoin d'un Pokémon pour mon combat de dresseur
//   c-no    { id, to, why }                (ami) non : declined, combat, busy, off, nogame, noteam, unsafe, reserve
//   c-ok    { id, to, pk, cle, area, sp, lv, nick }  (ami) oui : ce Pokémon, ses octets (base64, 236 octets), sa zone Soul Link
//   c-go    { id, to }                     (appelant) il est chez moi, le combat continue avec lui
//   c-x     { id, to, why }                (appelant) j'abandonne (fin du combat, ROM refuse, écriture impossible)
//   c-ret   { id, to, ko, pv, pm, st, pp } (appelant) fin du combat : l'état du Pokémon prêté (aussi dans le document)
//   c-ack   { id, to }                     (ami) rentré, état appliqué
//   p-prop  { id, ret, vie, n }            (un joueur) pacte : ramener le lien mort `ret`, sacrifier le lien vivant `vie`
//   p-vote  { id, ok, why }                (chacun, à tous) ma réponse
//   p-go    { id }                         (le proposeur) tous d'accord : chacun relève son Pokémon
//   p-ready { id, ok }                     (chacun, à tous) mon Pokémon est relevé (ou : impossible)
//   p-fin   { id, ok, why }                (le proposeur) c'est fait / c'est annulé

import { RateLimit } from './world.mjs';

export const ENS_V = 1;

/** Délais (ms) et limites. */
export const ENS = {
  pos: { minMs: 100, beatMs: 3000, burst: 30, everyMs: 50 }, // 10 Hz au plus ; un signe de vie toutes les 3 s à l'arrêt
  badges: { beatMs: 5000, relayMs: 15000 },
  staleMs: 20000, // un coéquipier sans nouvelles depuis ce temps n'est plus montré
  statusEveryMs: 5000,
  appel: {
    delaiMs: 15 * 60000, // 15 minutes RÉELLES de jeu entre deux appels
    askMs: 30000, // l'ami a 30 s pour répondre
    graceMs: 3000, // l'appelant attend un peu plus (le réseau)
    depotMs: 15000, // la ROM doit avoir pris le Pokémon (un état de retour) ou le combat s'est terminé
    pretMaxMs: 30 * 60000, // un prêt jamais rendu : l'ami reprend sa copie d'origine
    burst: 3, everyMs: 10000,
  },
  cimetiere: {
    boite: 17, // la boîte 18 du PC (index), puis les précédentes : comme moveToGraveyard (shared/gen4save.mjs)
    retardMs: 4000, // entre deux essais de rangement qui n'ont pas pris (jeu pas libre, lecture ratée)
    plusTardMs: 5 * 60000, // « Plus tard » : la notification revient après ce temps, ou dès qu'un autre Pokémon meurt
    afficheMs: 12000, // un résultat (rangé, revenu, refusé) reste affiché ce temps
    protegeMs: 120000, // un Pokémon que le Pacte vient de sortir du PC n'y est pas remis avant que son lien soit revenu
  },
  pacte: {
    voteMs: 60000, // temps laissé aux trois joueurs
    readyMs: 20000, // temps pour relever les trois Pokémon
    staleMs: 15000, // un pacte « en cours d'application » trouvé dans le document et laissé tel quel : on le termine
    cumul: true, // un badge commun donne droit à un pacte, utilisable plus tard (sinon : seulement au badge en cours)
  },
};

const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
export const okId = (id) => typeof id === 'string' && /^[\w-]{6,40}$/.test(id);
const okAreaKey = (k) => typeof k === 'string' && /^[\w:.-]{1,40}$/.test(k);
const randomHex = (bytes) => [...globalThis.crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
export const newId = () => randomHex(8);
const WHY = /^[a-zA-Z]{1,20}$/;
export const okWhy = (w) => (typeof w === 'string' && WHY.test(w) ? w : null);

// ---- position --------------------------------------------------------------------------------------------------------

/** La position lue dans la ROM : { carte, x, z, y, direction, avatar, sexe } (CONTRAT-ZONE : 0x00C) → message. */
export function packPos(p) {
  return { t: 'ens', op: 'pos', v: ENS_V, m: p.carte | 0, x: p.x | 0, z: p.z | 0, h: p.y | 0, d: p.direction | 0, s: p.avatar | 0, g: p.sexe | 0 };
}
export function unpackPos(m) {
  if (!m || m.t !== 'ens' || m.op !== 'pos' || !int(m.v, 1, 99)) return null;
  if (![m.m, m.x, m.z, m.h].every((n) => int(n, 0, 0xffff)) || !int(m.d, 0, 7) || !int(m.s, 0, 255) || !int(m.g, 0, 2)) return null;
  return { carte: m.m, x: m.x, z: m.z, y: m.h, direction: m.d, avatar: m.s, sexe: m.g };
}
export const posKey = (p) => (p ? `${p.carte}.${p.x}.${p.z}.${p.y}.${p.direction}.${p.avatar}.${p.sexe}` : '');

// ---- badges ----------------------------------------------------------------------------------------------------------

/** Le nombre de bits à 1 d'un octet de badges. */
export const bits = (n) => { let c = 0; for (let v = n & 0xff; v; v >>= 1) c += v & 1; return c; };

/** Mes badges lus dans la ROM ({ johto, kanto, ligue }, CONTRAT-ZONE 0x01C) → message (16 bits + la Ligue). */
export function packBadges(b) {
  return { t: 'ens', op: 'bdg', v: ENS_V, b: ((b.johto & 0xff) | ((b.kanto & 0xff) << 8)) & 0xffff, l: b.ligue ? 1 : 0 };
}
export function unpackBadges(m) {
  if (!m || m.t !== 'ens' || m.op !== 'bdg' || !int(m.v, 1, 99) || !int(m.b, 0, 0xffff) || !int(m.l, 0, 1)) return null;
  return { johto: m.b & 0xff, kanto: m.b >> 8, ligue: m.l };
}
export const badgesKey = (b) => (b ? `${b.johto}.${b.kanto}.${b.ligue}` : '');

/** Le nombre d'arènes battues (Johto + Kanto ; la Ligue n'est pas un badge). */
export const nbBadges = (b) => (b ? bits(b.johto) + bits(b.kanto) : 0);

/**
 * Ce que la ROM écrit à la porte d'une arène (CONTRAT-ZONE 0x060) : le nombre MINIMAL de badges Johto, de badges Kanto,
 * et la Ligue faite par TOUS, parmi les coéquipiers donnés (une liste de { johto, kanto, ligue } ; un coéquipier inconnu
 * compte 0 badge : la porte reste fermée).
 */
export function minimaEquipe(autres, nombre) {
  const liste = Array.from({ length: nombre }, (_, i) => autres[i] || { johto: 0, kanto: 0, ligue: 0 });
  if (!liste.length) return { johto: 0, kanto: 0, ligue: 0 };
  return {
    johto: Math.min(...liste.map((b) => bits(b.johto))),
    kanto: Math.min(...liste.map((b) => bits(b.kanto))),
    ligue: liste.every((b) => b.ligue) ? 1 : 0,
  };
}

/** Les badges communs aux joueurs (le plus petit total des trois) : ce qui donne droit à un Pacte. */
export const badgesCommuns = (tous) => (tous.length ? Math.min(...tous.map(nbBadges)) : 0);

// ---- état ------------------------------------------------------------------------------------------------------------

/** « libre » 0, « sauvage » 1, « dresseur » 2. */
export const packStatut = ({ combat = 0, pret = false } = {}) => ({ t: 'ens', op: 'st', v: ENS_V, c: combat | 0, p: pret ? 1 : 0 });
export function unpackStatut(m) {
  if (!m || m.t !== 'ens' || m.op !== 'st' || !int(m.v, 1, 99) || !int(m.c, 0, 2) || !int(m.p, 0, 1)) return null;
  return { combat: m.c, pret: m.p === 1 };
}

// ---- appel à un ami --------------------------------------------------------------------------------------------------

/** Le Pokémon prêté, pour le réseau. `pk` : base64 de 236 octets (vérifié à l'arrivée par l'appelant). */
export function packOk({ id, to, pk, cle, area, espece, niveau, surnom = '' }) {
  return { t: 'ens', op: 'c-ok', id, to, pk, cle, area: area || '', sp: espece | 0, lv: niveau | 0, nick: String(surnom || '').slice(0, 12) };
}
export function unpackOk(m) {
  if (!m || m.t !== 'ens' || m.op !== 'c-ok' || !okId(m.id) || typeof m.pk !== 'string' || m.pk.length !== 316) return null;
  if (typeof m.cle !== 'string' || !/^[0-9a-f]{8}-\d{1,5}-\d{1,5}$/.test(m.cle)) return null;
  if (!int(m.sp, 1, 2047) || !int(m.lv, 1, 100)) return null;
  const area = m.area === '' || m.area == null ? null : okAreaKey(m.area) ? m.area : undefined;
  if (area === undefined) return null;
  return { id: m.id, pk: m.pk, cle: m.cle, area, espece: m.sp, niveau: m.lv, surnom: typeof m.nick === 'string' ? m.nick.slice(0, 12) : '' };
}

/** L'état de retour du Pokémon prêté (CONTRAT-ZONE 0x344), pour le réseau et pour le document. */
export function packRetour({ ko, pv, pvMax, statut, pp }) {
  return { ko: ko ? 1 : 0, pv: pv | 0, pm: pvMax | 0, st: statut >>> 0, pp: [0, 1, 2, 3].map((i) => (pp?.[i] | 0) & 0xff) };
}
export function unpackRetour(r) {
  if (!r || typeof r !== 'object' || !int(r.ko, 0, 1) || !int(r.pv, 0, 0xffff) || !int(r.pm, 0, 0xffff) || !int(r.st, 0, 0xffffffff)) return null;
  if (!Array.isArray(r.pp) || r.pp.length !== 4 || !r.pp.every((v) => int(v, 0, 255))) return null;
  return { ko: r.ko === 1 || r.pv === 0, pv: r.pv, pvMax: r.pm, statut: r.st, pp: r.pp.slice() };
}

// ---- pacte -----------------------------------------------------------------------------------------------------------

export const PACTE_OPS = ['p-prop', 'p-vote', 'p-go', 'p-ready', 'p-fin'];
export const APPEL_OPS = ['c-ask', 'c-no', 'c-ok', 'c-go', 'c-x', 'c-ret', 'c-ack'];

export function unpackProp(m) {
  if (!m || m.t !== 'ens' || m.op !== 'p-prop' || !okId(m.id) || !okAreaKey(m.ret) || !okAreaKey(m.vie) || m.ret === m.vie || !int(m.n, 0, 99)) return null;
  return { id: m.id, ret: m.ret, vie: m.vie, n: m.n };
}

// ---- le délai de l'Appel à un ami -----------------------------------------------------------------------------------

/**
 * Le délai entre deux Appels à un ami : 15 minutes de jeu RÉEL, à l'horloge de cet ordinateur. Il ne compte que quand le
 * jeu tourne vraiment : l'émulateur est prêt, pas en pause et son compteur d'images avance (une fenêtre figée, un état en
 * chargement, l'ordinateur en veille ne comptent pas : un intervalle plus long que `pasMax` est coupé). L'accélération
 * (× 4) fait avancer le jeu plus vite, pas cette horloge : on ne lit jamais l'horloge du jeu.
 *
 *   now()      l'horloge réelle (ms)
 *   source()   { pret: l'émulateur est prêt, pause: il est en pause, images: son compteur d'images }
 *   charger()  → le temps restant gardé (ms) ou null ; enregistrer(ms) : le garde (dans les données de la partie)
 */
export class HorlogeAppel {
  constructor({ now = () => Date.now(), source, charger = () => null, enregistrer = () => {}, total = ENS.appel.delaiMs, pasMax = 2500, gardeMs = 10000 } = {}) {
    Object.assign(this, { now, source, charger, enregistrer, total, pasMax, gardeMs });
    const g = charger();
    this.reste = Number.isFinite(g) ? Math.max(0, Math.min(total, g)) : 0; // (un premier appel est possible tout de suite)
    this.avant = this.reste; // le temps restant avant le dernier démarrage (pour `annuler`)
    this.dernier = null; // l'heure du dernier tick
    this.images = null;
    this.enregistre = this.reste;
  }

  /** À appeler une fois par seconde environ. */
  tick() {
    const maintenant = this.now();
    const s = this.source?.() || {};
    const avance = Number.isFinite(s.images) && this.images !== null && s.images > this.images;
    const tourne = !!s.pret && !s.pause && avance;
    if (this.dernier !== null && tourne && this.reste > 0) {
      const dt = Math.max(0, Math.min(maintenant - this.dernier, this.pasMax));
      this.reste = Math.max(0, this.reste - dt);
      if (this.reste === 0 || this.enregistre - this.reste >= this.gardeMs) this._garder();
    }
    this.dernier = maintenant;
    this.images = Number.isFinite(s.images) ? s.images : null;
  }

  _garder() {
    this.enregistre = this.reste;
    try {
      this.enregistrer(Math.round(this.reste));
    } catch (e) {
      console.warn('délai de l’appel', e);
    }
  }

  restant() {
    return Math.ceil(this.reste);
  }
  disponible() {
    return this.reste <= 0;
  }
  /** L'appel est accepté et le Pokémon est chez l'appelant : les 15 minutes commencent. */
  demarrer() {
    this.avant = this.reste;
    this.reste = this.total;
    this._garder();
  }
  /** Le prêt n'a finalement pas eu lieu : le délai redevient ce qu'il était. */
  annuler() {
    this.reste = this.avant;
    this._garder();
  }
}

export { RateLimit };
