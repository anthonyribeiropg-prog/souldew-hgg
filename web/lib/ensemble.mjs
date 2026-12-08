// Mode « Ensemble » (Soul Link à trois, coopératif), la moitié de l'application : un concentrateur par liaison de la
// partie, comme celui de « jouer ensemble » (web/lib/together.mjs). Il fait :
//   - se voir : ma position (lue dans la ROM, ≤ 10 Hz, seulement si elle change) part vers les coéquipiers ; la leur est
//     écrite dans la zone partagée pour que la ROM les dessine ;
//   - avancer ensemble : mes badges partent vers les coéquipiers (aussi par le relais) ; les minimums des deux autres
//     sont écrits dans la zone pour les portes d'arène ;
//   - l'Appel à un ami (shared/ensemble-appel.mjs) et son délai (shared/ensemble.mjs HorlogeAppel), le Pacte de
//     résurrection (shared/ensemble-pacte.mjs) ;
//   - le Soul Link : les morts et les résurrections passent par le document de la partie (run.mjs markDead / revive), donc
//     arrivent chez les trois tout seuls.
//
// Le mode n'agit que s'il est actif : `actif` (réglage donné à `attachEnsemble` ou `setActif`), sinon la variable de jeu
// 0x405F lue par la mémoire (`mem.actif()`). La vue Play l'alimente : setMemoire, setSource (horloge du jeu), tout le reste
// est ici.
import { useEffect, useState } from '/vendor/htm-preact.mjs';
import {
  ENS, packPos, unpackPos, posKey, packBadges, unpackBadges, badgesKey, minimaEquipe, badgesCommuns, packStatut, unpackStatut,
  HorlogeAppel, RateLimit, APPEL_OPS, PACTE_OPS,
} from '/shared/ensemble.mjs';
import { AppelDesk } from '/shared/ensemble-appel.mjs';
import { pkEnBase64, pkDeBase64, lirePk } from '/shared/ensemble-pk.mjs';
import { PacteDesk } from '/shared/ensemble-pacte.mjs';
import * as Run from './run.mjs';

const TICK_MS = 500;
const POS_MS = 100;
const CLOCK_MS = 1000;
const hubs = new WeakMap(); // SyncLink → EnsembleHub

/** Le hub d'une liaison (créé au premier appel ; `doc`, `manifest` pour le Soul Link et la mémoire du délai). */
export function attachEnsemble(link, { doc = null, manifest = null, actif = null } = {}) {
  if (!link) return null;
  let h = hubs.get(link);
  if (h) {
    h.setRun(doc, manifest);
    return h;
  }
  h = new EnsembleHub(link, { doc, manifest, actif });
  hubs.set(link, h);
  return h;
}
export const ensembleFor = (link) => (link ? hubs.get(link) || null : null);

/** Un crochet Preact : le hub de cette liaison (null sans), redessiné à chaque changement. */
export function useEnsemble(link) {
  const h = ensembleFor(link);
  const [, set] = useState(0);
  useEffect(() => (h ? h.on(() => set((n) => n + 1)) : undefined), [h]);
  return h;
}

/** Le Soul Link vu par le mode, au-dessus du document de la partie (run.mjs) : les zones, les morts, les résurrections. */
export function liensDeRun(doc, manifest, deps = Run) {
  const slots = () => deps.slotsOf(manifest);
  const zonesBrutes = () => {
    const areas = new Set();
    for (const k of Object.keys(doc.scan('enc:'))) areas.add(k.slice(0, k.lastIndexOf(':')));
    return [...areas];
  };
  return {
    /** Les liens complets (un Pokémon capturé par chaque joueur) : { area, morte }. */
    zones() {
      const out = [];
      for (const area of zonesBrutes()) {
        const st = deps.pairState(doc, area, slots());
        const complet = Object.values(st.encs).every((e) => e?.outcome === 'caught');
        if (complet && (st.state === 'linked' || st.state === 'dead')) out.push({ area, morte: st.state === 'dead' });
      }
      return out;
    },
    cleDe: (area, slot) => deps.encounter(doc, area, slot)?.key || null,
    /** La zone Soul Link du Pokémon de clé `cle` de `slot` (null : ce n'est pas un lien). */
    zoneDeCle(slot, cle) {
      if (!cle) return null;
      for (const [k, e] of Object.entries(doc.scan('enc:'))) {
        if (k.endsWith(`:${slot}`) && e?.key === cle && e.outcome === 'caught') return k.slice(0, k.length - slot.length - 1);
      }
      return null;
    },
    /** La mort explicite du lien (idempotent : false s'il est déjà mort). `cause` : 'pret' ou 'pacte'. */
    mourir(area, { slot, cause, id }) {
      const raison = cause === 'pacte'
        ? deps.msg('ens.cause.pacte', 'sacrificed for a resurrection pact')
        : deps.msg('ens.cause.pret', 'fell in a friend’s battle while on loan');
      return deps.markDead(doc, manifest, area, { slot, cause: raison, feedId: `ens-${cause}-${id}` });
    },
    revivre: (area) => deps.revive(doc, area, manifest),
  };
}

/** La partie (le document) comme mémoire du mode : les prêts, les retours, les pactes, le délai. */
export function ledgerDeDoc(get) {
  const doc = () => get();
  return {
    prets: () => Object.entries(doc()?.scan('ens:pret:') || {}),
    pret: (id) => doc()?.get(`ens:pret:${id}`, null),
    ecrirePret: (id, rec) => doc()?.set(`ens:pret:${id}`, rec),
    retour: (id) => doc()?.get(`ens:ret:${id}`, null),
    ecrireRetour: (id, rec) => doc()?.set(`ens:ret:${id}`, rec),
    pactes: () => Object.entries(doc()?.scan('ens:pacte:') || {}),
    ecrirePacte: (id, rec) => doc()?.set(`ens:pacte:${id}`, rec),
  };
}

export class EnsembleHub {
  constructor(link, { doc = null, manifest = null, now = () => Date.now(), actif = null, deps = Run } = {}) {
    this.link = link;
    this.me = link.slot;
    this.now = now;
    this.deps = deps;
    this.force = actif; // true / false : réglage donné ; null : la variable de jeu (mem.actif())
    this.mem = null;
    this.listeners = new Set();
    this.statuts = new Map(); // slot → { combat, pret, at }
    this.positions = new Map(); // slot → { pos, at }
    this.badges = new Map(); // slot → { johto, kanto, ligue }
    this.entrees = new Map(); // slot → RateLimit des positions reçues
    this.envoye = { pos: '', posAt: 0, badges: '', badgesAt: 0, badgesRelais: 0, statut: '', statutAt: 0 };
    this.ecrit = { coequipiers: '', minima: '' };
    // le cimetière en direct (les morts du Soul Link vont au PC) : ce que l'interface montre et l'essai en cours
    this.cim = { attente: '', occupe: false, plusTard: null, dernier: null, erreur: null, retour: null, essaiAt: 0, echec: '', demande: false, protege: new Map() };
    this.source = null;
    this.doc = null;
    this.manifest = null;
    const ledger = ledgerDeDoc(() => this.doc);
    this.horloge = new HorlogeAppel({
      now,
      source: () => this.source?.() || {},
      charger: () => {
        const v = this.doc?.get(`ens:cd:${this.me}`, null);
        return v && Number.isFinite(v.reste) ? v.reste : null;
      },
      enregistrer: (ms) => this.doc?.set(`ens:cd:${this.me}`, { reste: ms, at: Date.now() }),
    });
    const liens = {
      zones: () => (this.liens ? this.liens.zones() : []),
      cleDe: (a, s) => this.liens?.cleDe(a, s) || null,
      zoneDeCle: (s, c) => this.liens?.zoneDeCle(s, c) || null,
      mourir: (a, o) => this.liens?.mourir(a, o),
      revivre: (a) => this.liens?.revivre(a),
    };
    this.appel = new AppelDesk({
      me: this.me, send: (m) => this.send(m), now, horloge: this.horloge, ledger, liens,
      actif: () => this.actif(), presents: (s) => this.presente(s),
    });
    this.pacte = new PacteDesk({
      me: this.me, slots: [this.me], send: (m) => this.send(m, { relay: true }), now, ledger, liens,
      actif: () => this.actif(), presents: (s) => this.presente(s), communs: () => this.communs(),
    });
    Object.defineProperty(this.pacte, 'slots', { get: () => this.slots() });
    for (const d of [this.appel, this.pacte]) d.on(() => this._emit());
    this.offWorld = link.onWorld?.((m) => this._in(m)) || null;
    this.setRun(doc, manifest);
    this.timers = [setInterval(() => this.tick(), TICK_MS), setInterval(() => this.tickPos(), POS_MS), setInterval(() => this.horloge.tick(), CLOCK_MS)];
  }

  setRun(doc, manifest) {
    if (manifest) {
      this.manifest = manifest;
      if (this.doc) this.liens = liensDeRun(this.doc, manifest, this.deps);
    }
    if (doc && doc !== this.doc) {
      this.offDoc?.();
      this.doc = doc;
      if (this.manifest) this.liens = liensDeRun(doc, this.manifest, this.deps);
      this.offDoc = doc.subscribe((keys) => {
        if (keys.some((k) => k.startsWith('ens:'))) this._emit();
      });
      this.horloge.reste = (() => {
        const v = doc.get(`ens:cd:${this.me}`, null);
        return v && Number.isFinite(v.reste) ? Math.max(0, Math.min(this.horloge.total, v.reste)) : this.horloge.reste;
      })();
      this.appel.restore();
    }
  }

  slots() {
    return this.manifest ? this.deps.slotsOf(this.manifest) : [this.me, ...(this.link.others || [])];
  }

  on(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  _emit(e = { type: 'change' }) {
    for (const fn of this.listeners) {
      try {
        fn(e);
      } catch (err) {
        console.warn('ensemble listener', err);
      }
    }
  }

  // ---- le mode et la mémoire du jeu ---------------------------------------------------------------------------------
  /** Le mode Ensemble est-il actif dans cette partie ? Le réglage donné, sinon la variable de jeu 0x405F. */
  actif() {
    if (this.force !== null && this.force !== undefined) return !!this.force;
    return !!this.mem?.actif?.();
  }
  setActif(v) {
    this.force = v;
    this._emit();
  }
  /** La mémoire du jeu (MemoireEnsemble) : null quand le jeu s'arrête. Écrit le nombre magique de l'hôte. */
  setMemoire(mem) {
    this.mem = mem || null;
    this.appel.mem = this.mem;
    // (le Pacte ne relève que par moi : la copie d'origine d'un Pokémon rangé au PC lui revient d'ici)
    this.pacte.mem = this.mem ? { ranimer: (cle) => this._ranimerPacte(cle) } : null;
    this.envoye = { ...this.envoye, pos: '', badges: '', statut: '' };
    this.ecrit = { coequipiers: '', minima: '' };
    if (this.mem) Promise.resolve(this.mem.annoncerHote?.()).catch(() => {});
    this._emit();
  }
  /** Comment savoir si le jeu tourne vraiment : () → { pret, pause, images } (la vue Play : emu.ready, emu.paused(), emu.frames()). */
  setSource(fn) {
    this.source = fn;
  }

  /** Un partenaire est-il en ligne (un message récent de son application) ? */
  presente(slot) {
    const s = this.statuts.get(slot);
    return !!s && this.now() - s.at < ENS.staleMs;
  }
  /** L'état d'un partenaire (combat, prêt) tant qu'il est récent. */
  statutDe(slot) {
    return this.presente(slot) ? this.statuts.get(slot) : null;
  }
  badgesDe(slot) {
    if (this.badges.has(slot)) return this.badges.get(slot);
    const r = this.doc?.get(`ens:bdg:${slot}`, null);
    return r && Number.isInteger(r.johto) ? r : null;
  }
  /** Le nombre de badges communs aux joueurs de la partie (le plus petit total). */
  communs() {
    const s = this.slots();
    const liste = s.map((x) => (x === this.me ? this.mem?.lireBadges?.() || this.badgesDe(x) : this.badgesDe(x)));
    return badgesCommuns(liste.map((b) => b || { johto: 0, kanto: 0, ligue: 0 }));
  }

  /** Aux partenaires : en direct là où il y a un lien ; un message adressé (ou `relay`) passe aussi par le relais. */
  send(m, { relay = false } = {}) {
    if (!this.actif()) return new Set();
    const reached = this.link.sendWorld?.(m) || new Set();
    const others = this.link.others || [];
    const missing = m.to ? !reached.has(m.to) : others.some((s) => !reached.has(s));
    if ((m.to || relay) && missing) this.link.sendMessage?.({ world: { ...m, from: this.me } });
    return reached;
  }

  // ---- ce qui arrive ----------------------------------------------------------------------------------------------------
  _in(m) {
    if (!m || m.t !== 'ens' || typeof m.from !== 'string' || m.from === this.me) return;
    if (!(this.link.others || []).includes(m.from) || !this.actif()) return;
    if (m.op === 'pos' || m.op === 'pos-x') {
      if (!this.entrees.has(m.from)) this.entrees.set(m.from, new RateLimit({ burst: ENS.pos.burst, everyMs: ENS.pos.everyMs }));
      if (!this.entrees.get(m.from).take(this.now())) return;
      if (m.op === 'pos-x') this.positions.delete(m.from);
      else {
        const p = unpackPos(m);
        if (p) this.positions.set(m.from, { pos: p, at: this.now() });
      }
      this.dirty = true;
      this.statuts.set(m.from, { ...(this.statuts.get(m.from) || { combat: 0, pret: false }), at: this.now() });
    } else if (m.op === 'bdg') {
      const b = unpackBadges(m);
      if (!b) return;
      this.badges.set(m.from, b);
      this.statuts.set(m.from, { ...(this.statuts.get(m.from) || { combat: 0, pret: false }), at: this.now() });
      this.dirty = true;
      this._emit();
    } else if (m.op === 'st') {
      const st = unpackStatut(m);
      if (st) {
        this.statuts.set(m.from, { ...st, at: this.now() });
        this._emit();
      }
    } else if (APPEL_OPS.includes(m.op)) this.appel.receive(m).catch((e) => console.warn('appel', e));
    else if (PACTE_OPS.includes(m.op)) this.pacte.receive(m).catch((e) => console.warn('pacte', e));
  }

  // ---- ce que j'envoie ---------------------------------------------------------------------------------------------------
  /** Ma position, dix fois par seconde au plus, seulement si elle change (un signe de vie toutes les 3 s à l'arrêt). */
  tickPos() {
    if (!this.mem || !this.actif()) return;
    const now = this.now();
    const e = this.envoye;
    if (now - e.posAt < ENS.pos.minMs) return;
    const p = this.mem.lirePosition?.() || null;
    const key = posKey(p);
    if (key === e.pos && now - e.posAt < ENS.pos.beatMs) return;
    if (p) this.send(packPos(p));
    else if (e.pos) this.send({ t: 'ens', op: 'pos-x', v: 1 }); // (je ne suis plus sur la carte)
    this.envoye = { ...e, pos: key, posAt: now };
  }

  tick() {
    const now = this.now();
    // le nombre magique de l'hôte : écrit dès que le jeu est prêt, réécrit après une réinitialisation (même si le mode est encore inactif)
    if (this.mem && now - (this.annonceAt || 0) >= 1000 && !this.mem.hoteEnPlace?.()) {
      this.annonceAt = now;
      Promise.resolve(this.mem.annoncerHote?.()).catch(() => {});
    }
    if (this.actif() && this.mem) {
      const e = this.envoye;
      // mes badges : à chaque changement, et de temps en temps (aussi par le relais : la porte s'ouvre sans lien direct)
      const b = this.mem.lireBadges?.() || null;
      const bk = badgesKey(b);
      if (b && (bk !== e.badges || now - e.badgesAt >= ENS.badges.beatMs)) {
        const relais = bk !== e.badges || now - e.badgesRelais >= ENS.badges.relayMs;
        this.send(packBadges(b), { relay: relais });
        this.envoye = { ...e, badges: bk, badgesAt: now, badgesRelais: relais ? now : e.badgesRelais };
        if (bk !== e.badges) this.doc?.set(`ens:bdg:${this.me}`, b); // (retenus dans la partie : un coéquipier hors ligne compte quand même)
      }
      // mon état (combat, prêt en cours)
      const combat = this.mem.enCombatDresseur?.() ? 2 : this.mem.enCombat?.() ? 1 : 0;
      const st = packStatut({ combat, pret: this.appel.pretsOuverts().length > 0 || (!!this.appel.sortant && !this.appel.sortant.end && this.appel.sortant.phase === 'pret') });
      const sk = `${st.c}.${st.p}`;
      if (sk !== this.envoye.statut || now - this.envoye.statutAt >= ENS.statusEveryMs) {
        this.send(st, { relay: sk !== this.envoye.statut });
        this.envoye = { ...this.envoye, statut: sk, statutAt: now };
      }
      this._versLaRom();
    }
    this.appel.tick().catch((e) => console.warn('appel', e));
    this.pacte.tick();
    this._tickCimetiere().catch((e) => console.warn('cimetiere', e));
  }

  // ---- le cimetière en direct : les morts du Soul Link vont au PC --------------------------------------------------------
  // Un Pokémon de MON équipe est « mort » quand son lien est mort dans le document de la partie. On le range dans la boîte 18 du PC
  // (ou la boîte libre précédente) dans la RAM du jeu en cours, à l'état libre seulement, jamais le dernier Pokémon de l'équipe.
  // Par défaut on le propose (une notification, un clic) ; le réglage « automatique » est gardé par joueur dans le document.
  cimetiereAuto() {
    return !!this.doc?.get(`ens:auto:${this.me}`, false);
  }
  setCimetiereAuto(v) {
    this.doc?.set(`ens:auto:${this.me}`, !!v);
    this._emit();
  }
  /** La copie d'origine (236 octets) d'un de mes Pokémon rangés au PC, ou null. */
  _copie(cle) {
    return pkDeBase64(this.doc?.get(`ens:pc:${cle}`, null)?.pk);
  }
  /** Mes Pokémon d'équipe dont le lien est mort : [{ cle, area, espece, niveau, index }]. */
  mortsEnEquipe() {
    if (!this.liens || !this.mem) return [];
    const equipe = this.mem.lireEquipe?.() || [];
    if (!equipe.length) return [];
    const now = this.now();
    for (const [cle, fin] of this.cim.protege) if (fin <= now) this.cim.protege.delete(cle);
    const out = [];
    for (const z of this.liens.zones()) {
      if (!z.morte) continue;
      const cle = this.liens.cleDe(z.area, this.me);
      const m = cle && equipe.find((x) => x.cle === cle);
      if (m && !m.oeuf && !this.cim.protege.has(cle)) out.push({ cle, area: z.area, espece: m.espece, niveau: m.niveau, index: m.index });
    }
    return out.sort((a, b) => a.index - b.index);
  }
  /** Pour l'interface : ce qui attend, le dernier résultat, l'erreur, le Pokémon revenu du PC par un pacte. */
  cimetiere() {
    const now = this.now();
    const c = this.cim;
    const frais = (x) => (x && now - x.at < ENS.cimetiere.afficheMs ? x : null);
    return {
      morts: this.actif() ? this.mortsEnEquipe() : [], auto: this.cimetiereAuto(), occupe: c.occupe, attend: c.demande, boite: ENS.cimetiere.boite + 1,
      dernier: frais(c.dernier), erreur: c.erreur, retour: frais(c.retour), reporte: !!c.plusTard && now < c.plusTard.jusqua,
      sure: !!this.mem?.ecritureSure?.(),
    };
  }
  /** « Plus tard » : la notification revient dans quelques minutes, ou quand un autre Pokémon meurt. */
  plusTard() {
    const morts = this.mortsEnEquipe();
    this.cim.plusTard = { cles: morts.map((m) => m.cle).join(','), jusqua: this.now() + ENS.cimetiere.plusTardMs };
    this._emit();
  }
  /** « Ranger » : un clic. Rend le résultat de `rangerAuPc` (le même qu'en automatique). */
  async ranger() {
    this.cim.demande = true;
    this.cim.erreur = null;
    this._emit();
    return this._tickCimetiere();
  }
  async _tickCimetiere() {
    const c = this.cim;
    if (!this.actif() || !this.mem || c.occupe) return null;
    const morts = this.mortsEnEquipe();
    const cles = morts.map((m) => m.cle);
    const sig = cles.join(',');
    if (sig !== c.attente) {
      c.attente = sig;
      if (c.plusTard && !sig.split(',').every((k) => c.plusTard.cles.split(',').includes(k))) c.plusTard = null; // (un autre est mort : on le redit)
      this._emit();
    }
    if (!cles.length) {
      c.demande = false;
      if (c.erreur) { c.erreur = null; c.echec = ''; this._emit(); }
      return null;
    }
    const pacteOuvert = !!this.pacte.courant && !this.pacte.courant.end;
    if (pacteOuvert || !this.mem.momentSur?.()) return null; // (jamais en combat, menu, script ; pas pendant un pacte)
    const demande = c.demande;
    if (!demande && !this.cimetiereAuto()) return null;
    const maintenant = this.now();
    const signature = `${sig}|${this.mem.lireEquipe?.().length}`;
    if (!demande && (maintenant - c.essaiAt < ENS.cimetiere.retardMs || c.echec === signature)) return null; // (rien n'a changé depuis le refus : on n'insiste pas)
    c.demande = false;
    c.occupe = true;
    c.essaiAt = maintenant;
    this._emit();
    let r = null;
    try {
      r = await this.mem.rangerAuPc(cles, { boite: ENS.cimetiere.boite });
      if (r?.ok) {
        for (const x of r.ranges) if (x.pk) this.doc?.set(`ens:pc:${x.cle}`, { pk: pkEnBase64(x.pk), at: Date.now() }); // (la copie d'origine : le retour du Pacte en a besoin sans la ROM v3)
        c.dernier = { at: this.now(), boite: (r.boite ?? ENS.cimetiere.boite) + 1, ranges: r.ranges.map((x) => ({ cle: x.cle, espece: x.espece, niveau: x.niveau, boite: x.boite + 1 })), gardes: r.gardes || [] };
        c.erreur = null;
        c.echec = '';
      } else {
        c.erreur = r?.erreur || 'ecriture';
        c.echec = ['dernier', 'pleine', 'pasdepause'].includes(c.erreur) ? signature : '';
      }
    } catch (e) {
      c.erreur = 'ecriture';
      console.warn('rangerAuPc', e);
    } finally {
      c.occupe = false;
      this._emit();
    }
    return r;
  }
  /** Le Pacte relève mon Pokémon : dans l'équipe, ou revenu du PC où le cimetière l'avait rangé (sa copie d'origine est dans le document). */
  async _ranimerPacte(cle) {
    const copie = this._copie(cle);
    const r = await this.mem.ranimer(cle, { copie });
    if (r?.ok) {
      this.cim.protege.set(cle, this.now() + ENS.cimetiere.protegeMs); // (son lien est encore « mort » dans le document jusqu'à la fin du pacte)
      if (r.dePc || r.auPc) {
        this.cim.retour = { at: this.now(), cle, espece: r.espece || (copie ? lirePk(copie).espece : 0), revenu: !!r.dePc, boite: Number.isInteger(r.boite) ? r.boite + 1 : null };
        if (r.dePc) this.doc?.set(`ens:pc:${cle}`, null);
      }
      this._emit();
    }
    return r;
  }

  /** Ce que la ROM doit savoir des coéquipiers : leurs positions (≤ 10 Hz, quand elles changent) et leurs badges. */
  _versLaRom() {
    const now = this.now();
    const autres = this.slots().filter((s) => s !== this.me).sort();
    const liste = autres.slice(0, 3).map((s) => {
      const p = this.positions.get(s);
      const frais = p && now - p.at < ENS.staleMs;
      return frais ? { actif: true, slot: s, ...p.pos } : { actif: false, avatar: 0, sexe: 0, carte: 0, x: 0, z: 0, y: 0, direction: 0 };
    });
    while (liste.length < 3) liste.push({ actif: false, avatar: 0, sexe: 0, carte: 0, x: 0, z: 0, y: 0, direction: 0 });
    const ck = JSON.stringify(liste);
    if (ck !== this.ecrit.coequipiers) {
      this.ecrit.coequipiers = ck;
      Promise.resolve(this.mem.ecrireCoequipiers(liste)).catch(() => { this.ecrit.coequipiers = ''; });
    }
    const minima = minimaEquipe(autres.map((s) => this.badgesDe(s)).filter(Boolean), autres.length);
    const mk = JSON.stringify(minima);
    if (mk !== this.ecrit.minima) {
      this.ecrit.minima = mk;
      Promise.resolve(this.mem.ecrireBadgesEquipe(minima)).catch(() => { this.ecrit.minima = ''; });
    }
  }

  // ---- pour l'interface -------------------------------------------------------------------------------------------------
  /** Les partenaires que je peux appeler : [{ slot, enLigne, enCombat }]. */
  amis() {
    return this.slots().filter((s) => s !== this.me).map((slot) => ({ slot, enLigne: this.presente(slot), enCombat: (this.statutDe(slot)?.combat || 0) > 0 || !!this.statutDe(slot)?.pret }));
  }

  stop() {
    for (const t of this.timers) clearInterval(t);
    this.offWorld?.();
    this.offDoc?.();
  }
}
