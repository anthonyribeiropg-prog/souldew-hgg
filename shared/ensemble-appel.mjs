// Mode « Ensemble » : l'Appel à un ami, les deux côtés d'une seule classe (`AppelDesk`, comme `GiftDesk` de
// shared/together.mjs pour les cadeaux). Sans navigateur : les tests branchent deux bureaux l'un sur l'autre.
//
// Le flux (A l'appelant, F l'ami) :
//   A  appeler(F)        seulement en combat de dresseur, délai écoulé, un seul appel à la fois        → c-ask
//   F  reçoit            refusé d'office (c-no) si F est lui-même en combat, déjà en prêt, ou n'a pas de quoi prêter
//   F  repondre(i)       dans les 30 s : choisit un Pokémon de son équipe (ou refuse → c-no « declined »)
//                        le Pokémon QUITTE L'ÉQUIPE de F (mem.reserverPokemon) : F ne peut donc pas l'utiliser pendant
//                        le prêt (approche retenue, voir plus bas), sa copie d'origine est notée dans le document
//                        (`ens:pret:<id>`) AVANT d'être envoyée                                          → c-ok
//   A  reçoit c-ok       dépose le Pokémon (mem.deposerPokemonPrete), le délai de 15 min démarre         → c-go
//                        (échec du dépôt : c-x, le délai n'est pas consommé)
//   A  combat            la ROM fait entrer le prêté ; en fin de combat A lit l'état de retour (PV, PP, altération,
//                        K.O.) et l'écrit dans le document (`ens:ret:<id>`) + c-ret ; la ROM oublie (acquittement)
//   F  tick              dès que le jeu de F est dans un moment sûr, F remet SA copie d'origine dans l'équipe avec cet
//                        état (jamais l'expérience), puis c-ack. K.O. : mort explicite du lien Soul Link (chez les 3,
//                        par le document de la partie) AVANT de rendre le Pokémon, à 0 PV
//
// Pourquoi « le Pokémon quitte l'équipe de l'ami » : c'est la seule façon sûre d'empêcher qu'il soit utilisé (ni
// combat, ni PC, ni objet) pendant qu'un autre le joue ; refuser le prêt si l'ami est en combat ne suffit pas, il peut
// y entrer ensuite. Rien ne se perd : la copie d'origine est dans le document de la partie (donc sur les 3 ordinateurs
// et sur le disque), et F la reprend toute seule si le prêt ne revient jamais (`pretMaxMs`, 30 min) ou si A abandonne (c-x).
//
// Le délai ne consomme rien tant que le prêt n'a pas eu lieu : sans réponse, refus, écriture impossible ou refus de la
// ROM (combat fini entre-temps), il revient comme avant (`HorlogeAppel.annuler`).

import { ENS, newId, okId, okWhy, packOk, unpackOk, packRetour, unpackRetour, RateLimit } from './ensemble.mjs';
import { appliquerEtatPk, lirePk, pkDeBase64, pkEnBase64, pkValide } from './ensemble-pk.mjs';

const OUVERT = (x) => !!x && !x.end;

/**
 * - me, send(m), now()
 * - mem        MemoireEnsemble (ou null tant que le jeu ne tourne pas)
 * - horloge    HorlogeAppel (le délai de MES appels)
 * - actif()    le mode Ensemble est-il actif ?
 * - presents(slot)  ce partenaire est-il en ligne (statut récent) ?
 * - ledger     le document de la partie : { pret(id), prets() → [[id, rec]], ecrirePret(id, rec), retour(id), ecrireRetour(id, rec) }
 * - liens      le Soul Link : { zoneDeCle(slot, cle) → area | null, mourir(area, { slot, cause, id }) }
 * Événements, on(fn) → off : fn({ type: 'change' | 'echec' | 'refus' | 'pret' | 'rendu' | 'ko', … }).
 */
export class AppelDesk {
  constructor({ me, send, now = () => Date.now(), mem = null, horloge, actif = () => true, presents = () => true, ledger, liens, id = newId }) {
    Object.assign(this, { me, send, now, mem, horloge, actif, presents, ledger, liens, makeId: id });
    this.sortant = null; // mon appel : { id, to, phase, until, end, why, … }
    this.entrant = null; // un appel qui me vise : { id, from, phase, until, end, … }
    this.prets = new Map(); // id → mes Pokémon prêtés : { id, a, cle, area, sp, lv, nick, pk, at, phase, retour, fin }
    this.listeners = new Set();
    this.entrees = new Map(); // slot → RateLimit des appels reçus
    this.occupes = new Set(); // identifiants dont une écriture mémoire est en cours
  }

  on(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  _emit(type, extra = {}) {
    for (const fn of this.listeners) {
      try {
        fn({ type, ...extra });
      } catch (e) {
        console.warn('appel listener', e);
      }
    }
    if (type !== 'change') this._emit('change');
  }

  /** Mes prêts en cours chez les autres, pour l'interface. */
  pretsOuverts() {
    return [...this.prets.values()].filter(OUVERT);
  }

  // ---- reprise après un redémarrage ---------------------------------------------------------------------------------
  /** Ce que le document sait : mes prêts donnés non rendus, et mon appel en cours (le prêté est peut-être en combat). */
  restore() {
    for (const [id, r] of this.ledger.prets()) {
      if (!okId(id) || r?.state !== 'lent') continue;
      if (r.f === this.me && !this.prets.has(id)) {
        const pk = pkDeBase64(r.pk);
        if (pk) this.prets.set(id, { id, a: r.a, cle: r.cle, area: r.area || null, sp: r.sp, lv: r.lv, nick: r.nick || '', pk, at: r.at || this.now(), phase: 'pret', end: null });
      } else if (r.a === this.me && !this.sortant && !this.ledger.retour(id) && this.now() - (r.at || 0) < ENS.appel.pretMaxMs) {
        this.sortant = { id, to: r.f, phase: 'pret', depuis: this.now(), end: null, area: r.area || null, cle: r.cle, restaure: true };
      }
    }
    if (this.prets.size || this.sortant) this._emit('change');
  }

  // ---- l'appelant ----------------------------------------------------------------------------------------------------
  /** Pourquoi je ne peux pas appeler maintenant (null : je peux). */
  pourquoi() {
    if (!this.actif()) return 'off';
    if (!this.mem) return 'nogame';
    if (OUVERT(this.sortant)) return 'occupe';
    if (!this.mem.enCombatDresseur()) return 'dresseur';
    if (!this.horloge.disponible()) return 'delai';
    return null;
  }

  /** J'appelle `slot` : → l'appel, ou { error }. */
  appeler(slot) {
    if (!slot || slot === this.me) return { error: 'self' };
    const why = this.pourquoi();
    if (why) return { error: why };
    if (!this.presents(slot)) return { error: 'absent' };
    const g = { id: this.makeId(), to: slot, phase: 'demande', until: this.now() + ENS.appel.askMs + ENS.appel.graceMs, end: null, at: this.now() };
    this.sortant = g;
    this.send({ t: 'ens', op: 'c-ask', id: g.id, to: slot });
    this._emit('change');
    return g;
  }

  /** Je retire ma demande (avant la réponse). */
  annuler() {
    const g = this.sortant;
    if (!OUVERT(g) || g.phase !== 'demande') return false;
    this.send({ t: 'ens', op: 'c-x', id: g.id, to: g.to, why: 'cancel' });
    this._finSortant(g, 'annule', 'cancel');
    return true;
  }

  _finSortant(g, end, why = null, type = 'echec') {
    Object.assign(g, { end, why, phase: end, changedAt: this.now() });
    this._emit(type, { appel: g });
  }

  async _recevoirOk(m) {
    const g = this.sortant;
    const ok = unpackOk(m);
    if (!ok) return;
    if (!OUVERT(g) || g.id !== ok.id || g.to !== m.from || g.phase !== 'demande') {
      // (trop tard : l'ami a déjà sorti le Pokémon de son équipe – il doit le reprendre)
      this.send({ t: 'ens', op: 'c-x', id: ok.id, to: m.from, why: 'late' });
      return;
    }
    const pk = pkDeBase64(ok.pk);
    if (!pk || !pkValide(pk) || lirePk(pk).cle !== ok.cle) return this._abandon(g, 'invalid');
    if (!this.mem || !this.mem.enCombatDresseur()) return this._abandon(g, 'fin');
    Object.assign(g, { phase: 'depot', area: ok.area, cle: ok.cle, espece: ok.espece, niveau: ok.niveau, surnom: ok.surnom });
    this._emit('change');
    let res;
    try {
      res = await this.mem.deposerPokemonPrete(pk);
    } catch {
      res = { ok: false, erreur: 'ecriture' };
    }
    if (!res?.ok) return this._abandon(g, 'ecriture');
    this.horloge.demarrer(); // (le délai commence : le Pokémon est chez moi)
    Object.assign(g, { phase: 'pret', depuis: this.now(), delaiPris: true });
    this.send({ t: 'ens', op: 'c-go', id: g.id, to: g.to });
    this._emit('pret', { appel: g });
  }

  /** J'abandonne : l'ami reprend son Pokémon, le délai redevient ce qu'il était si je l'avais pris. */
  _abandon(g, why) {
    this.send({ t: 'ens', op: 'c-x', id: g.id, to: g.to, why });
    if (g.delaiPris) this.horloge.annuler();
    this.mem?.acquitterRetourPret?.();
    this._finSortant(g, 'echec', why);
  }

  /** Surveille la ROM pendant le prêt. */
  async _surveiller(g) {
    if (this.occupes.has(g.id) || !this.mem) return;
    const r = this.mem.lireRetourPret?.() || null;
    const depuis = this.now() - (g.depuis || 0);
    if (r?.etat === 'fini') {
      this.occupes.add(g.id);
      try {
        const ret = packRetour({ ko: r.ko, pv: r.pv, pvMax: r.pvMax, statut: r.statut, pp: r.pp });
        // (dans le document d'abord : l'ami le lit même si le message se perd ou si son application était fermée)
        this.ledger.ecrireRetour(g.id, { ...ret, a: this.me, f: g.to, at: this.now() });
        this.send({ t: 'ens', op: 'c-ret', id: g.id, to: g.to, ko: ret.ko, pv: ret.pv, pm: ret.pm, st: ret.st, pp: ret.pp });
        if (ret.ko && g.area) this.liens.mourir(g.area, { slot: g.to, cause: 'pret', id: g.id });
        Object.assign(g, { ko: !!ret.ko });
        await this.mem.acquitterRetourPret();
        this._finSortant(g, 'done', null, 'fin');
      } finally {
        this.occupes.delete(g.id);
      }
    } else if (r?.etat === 'refuse') {
      this._abandon(g, 'refus');
    } else if ((!r || r.etat === 'attente') && !this.mem.enCombatDresseur() && depuis > ENS.appel.depotMs) {
      // (le combat s'est terminé sans que le Pokémon entre)
      this._abandon(g, 'fin');
    } else if (r?.etat === 'entre' && g.phase !== 'entre') {
      g.entre = true;
      this._emit('change');
    }
  }

  // ---- l'ami ---------------------------------------------------------------------------------------------------------
  /** Les Pokémon que je peux prêter : [{ index, cle, espece, niveau, pv, pvMax, surnom, area }] (ni œuf, ni K.O.). */
  eligibles() {
    const equipe = this.mem?.lireEquipe?.() || [];
    if (equipe.filter((m) => !m.oeuf).length < 2) return []; // (jamais mon dernier Pokémon)
    return equipe.filter((m) => !m.oeuf && !m.ko && m.pv > 0).map((m) => ({ ...m, area: this.liens.zoneDeCle(this.me, m.cle) }));
  }

  _non(id, to, why) {
    this.send({ t: 'ens', op: 'c-no', id, to, why });
  }

  _demande(m) {
    if (!okId(m.id) || this.entrant?.id === m.id) return;
    if (!this.entrees.has(m.from)) this.entrees.set(m.from, new RateLimit({ burst: ENS.appel.burst, everyMs: ENS.appel.everyMs }));
    if (!this.entrees.get(m.from).take(this.now())) return;
    if (!this.actif()) return this._non(m.id, m.from, 'off');
    if (!this.mem) return this._non(m.id, m.from, 'nogame');
    if (OUVERT(this.entrant) || this.pretsOuverts().length) return this._non(m.id, m.from, 'busy');
    if (this.mem.enCombat()) return this._non(m.id, m.from, 'combat'); // (refusé d'office)
    if (!this.eligibles().length) return this._non(m.id, m.from, 'noteam');
    this.entrant = { id: m.id, from: m.from, phase: 'offre', until: this.now() + ENS.appel.askMs, end: null, at: this.now() };
    this._emit('change');
  }

  /**
   * Je réponds : `index` (le Pokémon de mon équipe) ou null (non merci). → { ok } | { error: 'unsafe' (pas maintenant : mon
   * jeu n'est pas libre, l'offre reste ouverte) | 'combat' | 'expire' | 'mon' | 'reserve' }.
   */
  async repondre(id, index) {
    const e = this.entrant;
    if (!OUVERT(e) || e.id !== id || e.phase !== 'offre') return { error: 'expire' };
    if (index === null || index === undefined) {
      this._non(id, e.from, 'declined');
      Object.assign(e, { end: 'declined', phase: 'declined', changedAt: this.now() });
      this._emit('refus', { appel: e });
      return { ok: true };
    }
    if (this.now() > e.until) return { error: 'expire' };
    if (this.mem.enCombat()) {
      this._non(id, e.from, 'combat');
      Object.assign(e, { end: 'combat', phase: 'combat', changedAt: this.now() });
      this._emit('refus', { appel: e });
      return { error: 'combat' };
    }
    if (!this.mem.momentSur()) return { error: 'unsafe' };
    const mon = this.eligibles().find((x) => x.index === index);
    if (!mon) return { error: 'mon' };
    e.phase = 'reserve';
    let res;
    try {
      res = await this.mem.reserverPokemon(index);
    } catch {
      res = { ok: false };
    }
    if (!res?.ok || !pkValide(res.pk)) {
      this._non(id, e.from, 'reserve');
      Object.assign(e, { end: 'reserve', phase: 'reserve', changedAt: this.now() });
      this._emit('refus', { appel: e });
      return { error: 'reserve' };
    }
    const info = lirePk(res.pk);
    const area = this.liens.zoneDeCle(this.me, info.cle);
    const rec = { a: e.from, f: this.me, cle: info.cle, area: area || null, sp: info.espece, lv: info.niveau, nick: mon.surnom || '', pk: pkEnBase64(res.pk), at: this.now(), state: 'lent' };
    // (dans le document AVANT de partir : même si tout s'arrête ici, la copie d'origine est gardée)
    this.ledger.ecrirePret(id, rec);
    this.prets.set(id, { id, a: e.from, cle: info.cle, area: area || null, sp: info.espece, lv: info.niveau, nick: rec.nick, pk: res.pk, at: rec.at, phase: 'pret', end: null });
    Object.assign(e, { end: 'accepte', phase: 'accepte', changedAt: this.now() });
    this.send(packOk({ id, to: e.from, pk: rec.pk, cle: info.cle, area: area || '', espece: info.espece, niveau: info.niveau, surnom: mon.surnom }));
    this._emit('pret', { pret: this.prets.get(id) });
    return { ok: true };
  }

  /** Mon Pokémon prêté revient (état de retour `ret`, ou null : tel qu'il est parti). */
  async _rendre(p, ret, fin) {
    if (this.occupes.has(p.id) || !this.mem?.momentSur()) return;
    this.occupes.add(p.id);
    try {
      // le K.O. : mort du lien Soul Link chez les trois (le document), AVANT de remettre le Pokémon à 0 PV dans mon équipe
      if (ret?.ko && p.area) this.liens.mourir(p.area, { slot: this.me, cause: 'pret', id: p.id });
      const pk = ret ? appliquerEtatPk(p.pk, ret) : p.pk;
      let res;
      try {
        res = await this.mem.restituerPokemon(pk);
      } catch {
        res = { ok: false };
      }
      if (!res?.ok) {
        // (l'équipe est pleine, le jeu n'est pas libre … : on réessaie, l'interface dit pourquoi)
        Object.assign(p, { retryAt: this.now() + 2000, erreur: res?.erreur || 'ecriture' });
        this._emit('change');
        return;
      }
      const rec = this.ledger.pret(p.id);
      if (rec) this.ledger.ecrirePret(p.id, { ...rec, state: 'done', fin, ko: !!ret?.ko, rendu: this.now() });
      Object.assign(p, { phase: 'rendu', end: 'rendu', fin, ko: !!ret?.ko, retour: ret || null, changedAt: this.now() });
      this.send({ t: 'ens', op: 'c-ack', id: p.id, to: p.a });
      this._emit(ret?.ko ? 'ko' : 'rendu', { pret: p });
    } finally {
      this.occupes.delete(p.id);
    }
  }

  // ---- les messages --------------------------------------------------------------------------------------------------
  /** Un message d'un partenaire (`from` posé par le canal). */
  async receive(m) {
    if (!m || m.t !== 'ens' || typeof m.from !== 'string' || m.from === this.me || m.to !== this.me || !okId(m.id)) return;
    if (!this.actif()) return;
    const g = this.sortant;
    switch (m.op) {
      case 'c-ask':
        return this._demande(m);
      case 'c-no':
        if (OUVERT(g) && g.id === m.id && g.to === m.from && g.phase === 'demande') {
          const why = okWhy(m.why) || 'declined';
          this._finSortant(g, why === 'declined' ? 'declined' : 'refused', why, 'refus');
        }
        return;
      case 'c-ok':
        return this._recevoirOk(m);
      case 'c-go': {
        const p = this.prets.get(m.id);
        if (OUVERT(p) && p.a === m.from) {
          p.chezLui = true;
          this._emit('change');
        }
        return;
      }
      case 'c-x': {
        const p = this.prets.get(m.id);
        if (OUVERT(p) && p.a === m.from) {
          p.aRendre = { ret: null, fin: 'annule' }; // (jamais parti pour de bon : ma copie d'origine, telle quelle)
          this._emit('change');
        }
        const e = this.entrant;
        if (OUVERT(e) && e.id === m.id && e.from === m.from) {
          Object.assign(e, { end: 'withdrawn', phase: 'withdrawn', changedAt: this.now() });
          this._emit('refus', { appel: e });
        }
        return;
      }
      case 'c-ret': {
        const p = this.prets.get(m.id);
        const ret = unpackRetour({ ko: m.ko, pv: m.pv, pm: m.pm, st: m.st, pp: m.pp });
        if (OUVERT(p) && p.a === m.from && ret && !p.aRendre) p.aRendre = { ret, fin: 'retour' };
        return;
      }
      case 'c-ack':
        if (g && g.id === m.id && g.to === m.from) this._emit('rendu', { appel: g });
        return;
      default:
    }
  }

  /** Délais, surveillance de la ROM, restitutions : à appeler deux fois par seconde environ. Rend une promesse. */
  tick() {
    const now = this.now();
    const travaux = [];
    const g = this.sortant;
    if (g?.end) {
      if (now - (g.changedAt || 0) > 15000) (this.sortant = null), this._emit('change');
    } else if (g) {
      if (g.phase === 'demande' && now > g.until) {
        this.send({ t: 'ens', op: 'c-x', id: g.id, to: g.to, why: 'expired' });
        this._finSortant(g, 'expired', 'expired');
      } else if (g.phase === 'pret') travaux.push(this._surveiller(g));
    }
    const e = this.entrant;
    if (e?.end) {
      if (now - (e.changedAt || 0) > 15000) (this.entrant = null), this._emit('change');
    } else if (e && e.phase === 'offre') {
      if (now > e.until) {
        this._non(e.id, e.from, 'expired');
        Object.assign(e, { end: 'expired', phase: 'expired', changedAt: now });
        this._emit('refus', { appel: e });
      } else if (this.mem?.enCombat()) {
        // (je suis entré dans un combat pendant que l'offre était ouverte)
        this._non(e.id, e.from, 'combat');
        Object.assign(e, { end: 'combat', phase: 'combat', changedAt: now });
        this._emit('refus', { appel: e });
      }
    }
    for (const p of this.prets.values()) {
      if (p.end) {
        if (now - (p.changedAt || 0) > 15000) (this.prets.delete(p.id), this._emit('change'));
        continue;
      }
      if (p.retryAt && now < p.retryAt) continue;
      let todo = p.aRendre;
      if (!todo) {
        const brut = this.ledger.retour(p.id); // (le document : le message s'est peut-être perdu ; écrit par l'appelant seulement)
        const r = brut && brut.a === p.a ? unpackRetour(brut) : null;
        if (r) todo = { ret: r, fin: 'retour' };
        else if (now - p.at > ENS.appel.pretMaxMs) todo = { ret: null, fin: 'delai' };
      }
      if (todo) travaux.push(this._rendre(p, todo.ret, todo.fin));
    }
    return Promise.all(travaux);
  }
}
