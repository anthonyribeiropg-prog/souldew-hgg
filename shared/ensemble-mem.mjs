// Mode « Ensemble » : l'INTERFACE d'accès à la mémoire du jeu (la ROM HeartGold Generations+ patchée) et son
// implémentation factice pour les tests. Tout le reste du mode (concentrateur, appel, pacte, interface) ne parle à la ROM
// que par ces méthodes. L'implémentation RÉELLE (adresses, zone partagée de CONTRAT-ZONE.md) est dans UN seul fichier :
// web/lib/ensemble-rom.mjs.
//
// Les LECTURES sont synchrones (le miroir de la RAM de l'émulateur, 10 Hz) ; les ÉCRITURES rendent une promesse
// (l'émulateur les écrit entre deux images). Une lecture qui n'a pas de sens maintenant (jeu pas lancé, zone absente)
// rend null ; une écriture qui échoue rend { ok: false, erreur }.

/**
 * @typedef {{ carte:number, x:number, z:number, y:number, direction:number, avatar:number, sexe:number }} PositionEnsemble
 * @typedef {{ johto:number, kanto:number, ligue:number }} BadgesEnsemble  (octets de bits ; Ligue 0/1)
 * @typedef {{ index:number, cle:string, espece:number, niveau:number, pv:number, pvMax:number, ko:boolean, oeuf:boolean, surnom:string, pk:Uint8Array }} PokemonEquipe
 * @typedef {{ etat:'attente'|'entre'|'fini'|'refuse', emplacement:number, mode:number, ko:boolean, pv:number, pvMax:number, statut:number, pp:number[] }} RetourPret
 */

export class MemoireEnsemble {
  // ---- le mode ------------------------------------------------------------------------------------------------------
  /** Le mode Ensemble est-il choisi dans cette partie (variable 0x405F = champ 0x028 de la zone) ET la zone vit-elle ? */
  actif() { return false; }
  /** Le nombre magique de l'hôte est-il en place ? (faux : il faut `annoncerHote`, au début ou après une réinitialisation) */
  hoteEnPlace() { return true; }
  /** Écrit (ou réécrit) le nombre magique ENS1 de la zone : à la connexion et après une réinitialisation de l'émulateur. */
  async annoncerHote() { return { ok: false, erreur: 'nonbranche' }; }

  // ---- ce que la ROM dit de moi --------------------------------------------------------------------------------------
  /** Ma position sur la carte, ou null (hors carte, pas lisible). */
  lirePosition() { return null; }
  /** Mes badges. */
  lireBadges() { return null; }
  /** Combat en cours (sauvage ou dresseur) ? */
  enCombat() { return false; }
  /** Combat de dresseur (champions compris) ? */
  enCombatDresseur() { return false; }
  /** Moment sûr pour toucher à l'équipe : sur la carte, libre, ni script, ni menu, ni combat. */
  momentSur() { return false; }
  /** Mon équipe (de 0 à 6) avec les octets de chaque Pokémon. */
  lireEquipe() { return []; }

  // ---- les coéquipiers -----------------------------------------------------------------------------------------------
  /**
   * Les (au plus deux) coéquipiers à dessiner : [{ actif, avatar, sexe, carte, x, z, y, direction }] (l'ordre est celui
   * des places, stable). La ROM ne les montre que sur ma carte.
   */
  async ecrireCoequipiers(_liste) { return { ok: false, erreur: 'nonbranche' }; }
  /** Les badges des coéquipiers pour les portes d'arène : les minimums { johto, kanto, ligue } (nombres, Ligue 0/1). */
  async ecrireBadgesEquipe(_minima) { return { ok: false, erreur: 'nonbranche' }; }

  // ---- l'appelant : le Pokémon prêté dans mon combat -----------------------------------------------------------------
  /** Dépose le Pokémon prêté (236 octets) et demande son entrée au prochain choix d'action. → { ok } */
  async deposerPokemonPrete(_pk) { return { ok: false, erreur: 'nonbranche' }; }
  /** L'état du prêt vu par la ROM (null : rien en cours). `fini` : le combat est terminé, le retour est lisible. */
  lireRetourPret() { return null; }
  /** Le retour a été lu et gardé : la ROM peut oublier (l'état revient à « rien »). */
  async acquitterRetourPret() { return { ok: true }; }

  // ---- l'ami qui prête : mon Pokémon part, puis revient ---------------------------------------------------------------
  /**
   * Retire le Pokémon `index` de mon équipe pour toute la durée du prêt (il n'est plus utilisable) et rend sa copie
   * d'origine. { ok, pk } ou { ok: false, erreur }. HORS CONTRAT v1 (la ROM n'a pas cette commande) : voir ensemble-rom.mjs.
   */
  async reserverPokemon(_index) { return { ok: false, erreur: 'nonbranche' }; }
  /** Remet `pk` (la copie d'origine, déjà mise à jour de l'état de retour) dans mon équipe. HORS CONTRAT v1. */
  async restituerPokemon(_pk) { return { ok: false, erreur: 'nonbranche' }; }
  /**
   * Relève le Pokémon de clé `cle` : dans l'équipe, PV remplis et altération ôtée ; rangé au PC (cimetière), il revient dans l'équipe
   * s'il y a de la place et que le jeu est libre (`copie` : sa copie d'origine de 236 octets), sinon il y reste. HORS CONTRAT v1.
   * → { ok, revenu?, auPc?, boite? }
   */
  async ranimer(_cle, _opts) { return { ok: false, erreur: 'nonbranche' }; }

  // ---- le PC : le cimetière en direct --------------------------------------------------------------------------------
  /** Peut-on écrire dans l'équipe et le PC sans abîmer un Pokémon (le lecteur sait avancer d'une image puis s'arrêter) ? */
  ecritureSure() { return false; }
  /** Où est ce Pokémon dans le PC ? { boite (0 à 29), case } ou null. */
  trouverAuPc(_cle) { return null; }
  /**
   * Range des Pokémon de l'équipe (clés « pid-tid-sid ») dans le PC : la boîte 18 (index 17), puis les précédentes. À l'état libre
   * seulement ; jamais le dernier Pokémon de l'équipe ; rien n'est modifié si une écriture ne prend pas ou si les boîtes sont pleines.
   * → { ok, ranges: [{ cle, espece, niveau, boite, case, pk }], gardes: [cle], boite } ou { ok: false, erreur: 'unsafe' | 'absent' |
   * 'dernier' | 'pleine' | 'ecriture' | 'illisible' | 'pasdepause' }. `pk` : la copie d'origine (236 octets) pour le retour.
   */
  async rangerAuPc(_cles, _opts) { return { ok: false, erreur: 'nonbranche' }; }
  /** Reprend dans l'équipe un Pokémon du PC (`copie` : sa copie d'origine) → { ok, boite, case } ou { ok: false, erreur }. */
  async sortirDuPc(_cle, _opts) { return { ok: false, erreur: 'nonbranche' }; }
}

/**
 * Implémentation factice : tout est réglable depuis le test, tout ce qui est écrit est gardé pour être relu.
 * Les mêmes règles que la vraie (une réserve retire le Pokémon de l'équipe, une restitution le remet).
 */
export class MemoireFactice extends MemoireEnsemble {
  constructor(opts = {}) {
    super();
    this.mode = opts.mode ?? true;
    this.position = opts.position ?? { carte: 1, x: 10, z: 10, y: 0, direction: 1, avatar: 0, sexe: 0 };
    this.badges = opts.badges ?? { johto: 0, kanto: 0, ligue: 0 };
    this.combat = opts.combat ?? 0; // 0 libre, 1 sauvage, 2 dresseur
    this.sur = opts.sur ?? true; // moment sûr
    this.equipe = opts.equipe ?? [];
    this.coequipiers = null; // dernier écrit
    this.minima = null; // dernier écrit
    this.ecritures = 0;
    this.deposes = []; // les prêts déposés
    this.retour = null; // ce que lireRetourPret rend
    this.restitues = []; // pk restitués
    this.ranimes = []; // clés relevées
    this.echecs = new Set(opts.echecs || []); // noms de méthodes qui échouent : 'deposer', 'reserver', 'restituer', 'ranimer', 'ranger', 'sortir'
    this.pc = opts.pc ?? []; // le PC : [{ cle, pk, boite, case }]
    this.pcLibres = opts.pcLibres ?? 100; // cases libres dans les boîtes 18 à 1
    this.rangements = []; // les appels de rangerAuPc qui ont abouti
    this.revenus = []; // les clés revenues du PC dans l'équipe
    this.sure = opts.sure ?? true; // ecritureSure()
    this.acquittements = 0;
    this.annonces = 0;
  }
  actif() { return !!this.mode; }
  async annoncerHote() { this.annonces++; return { ok: true }; }
  lirePosition() { return this.position ? { ...this.position } : null; }
  lireBadges() { return this.badges ? { ...this.badges } : null; }
  enCombat() { return this.combat > 0; }
  enCombatDresseur() { return this.combat === 2; }
  momentSur() { return !!this.sur && this.combat === 0; }
  lireEquipe() { return this.equipe.map((m, i) => ({ ...m, index: i })); }
  async ecrireCoequipiers(liste) { this.coequipiers = JSON.parse(JSON.stringify(liste)); this.ecritures++; return { ok: true }; }
  async ecrireBadgesEquipe(minima) { this.minima = { ...minima }; this.ecritures++; return { ok: true }; }
  async deposerPokemonPrete(pk) {
    if (this.echecs.has('deposer')) return { ok: false, erreur: 'ecriture' };
    this.deposes.push(pk);
    this.retour = { etat: 'attente', emplacement: 0, mode: 0, ko: false, pv: 0, pvMax: 0, statut: 0, pp: [0, 0, 0, 0] };
    return { ok: true };
  }
  lireRetourPret() { return this.retour ? { ...this.retour, pp: this.retour.pp.slice() } : null; }
  async acquitterRetourPret() { this.acquittements++; this.retour = null; return { ok: true }; }
  async reserverPokemon(index) {
    if (this.echecs.has('reserver')) return { ok: false, erreur: 'ecriture' };
    const m = this.equipe[index];
    if (!m) return { ok: false, erreur: 'absent' };
    this.equipe.splice(index, 1);
    return { ok: true, pk: m.pk };
  }
  async restituerPokemon(pk) {
    if (this.echecs.has('restituer')) return { ok: false, erreur: 'ecriture' };
    this.restitues.push(pk);
    this.equipe.push({ pk, cle: 'restitue', espece: 0, niveau: 0, pv: 0, pvMax: 0, ko: false, oeuf: false, surnom: '' });
    return { ok: true };
  }
  async ranimer(cle, { copie = null } = {}) {
    if (this.echecs.has('ranimer')) return { ok: false, erreur: 'ecriture' };
    const i = this.equipe.findIndex((m) => m.cle === cle);
    if (i >= 0) {
      this.ranimes.push(cle);
      return { ok: true, revenu: true };
    }
    const x = this.pc.find((p) => p.cle === cle);
    if (!x) { this.ranimes.push(cle); return { ok: true }; }
    this.ranimes.push(cle);
    if (!copie || !this.sur || this.combat !== 0 || this.equipe.length >= 6) return { ok: true, auPc: true, boite: x.boite };
    const r = await this.sortirDuPc(cle, { copie });
    return r.ok ? { ok: true, revenu: true, dePc: true, boite: x.boite } : { ok: true, auPc: true, boite: x.boite, raison: r.erreur };
  }
  ecritureSure() { return !!this.sure; }
  trouverAuPc(cle) {
    const x = this.pc.find((p) => p.cle === cle);
    return x ? { boite: x.boite, case: x.case, espece: 0 } : null;
  }
  async rangerAuPc(cles, { boite = 17 } = {}) {
    if (!this.sure) return { ok: false, erreur: 'pasdepause' };
    if (!this.momentSur()) return { ok: false, erreur: 'unsafe' };
    if (this.echecs.has('ranger')) return { ok: false, erreur: 'ecriture' };
    let idx = this.equipe.map((m, i) => (cles.includes(m.cle) ? i : -1)).filter((i) => i >= 0);
    if (!idx.length) return { ok: false, erreur: 'absent' };
    const gardes = [];
    if (idx.length >= this.equipe.length) { gardes.push(this.equipe[idx[0]].cle); idx = idx.slice(1); }
    if (!idx.length) return { ok: false, erreur: 'dernier', gardes };
    if (this.pcLibres < idx.length) return { ok: false, erreur: 'pleine', gardes };
    const ranges = idx.map((i, k) => ({ cle: this.equipe[i].cle, espece: this.equipe[i].espece, niveau: this.equipe[i].niveau, boite, case: this.pc.length + k, pk: this.equipe[i].pk }));
    this.equipe = this.equipe.filter((_, i) => !idx.includes(i));
    for (const r of ranges) this.pc.push({ cle: r.cle, pk: r.pk, boite: r.boite, case: r.case });
    this.pcLibres -= ranges.length;
    this.rangements.push(ranges.map((r) => r.cle));
    return { ok: true, ranges, gardes, boite };
  }
  async sortirDuPc(cle, { copie = null } = {}) {
    if (!this.sure) return { ok: false, erreur: 'pasdepause' };
    if (!this.momentSur()) return { ok: false, erreur: 'unsafe' };
    if (this.echecs.has('sortir')) return { ok: false, erreur: 'ecriture' };
    const k = this.pc.findIndex((p) => p.cle === cle);
    if (k < 0) return { ok: false, erreur: 'absent' };
    if (this.equipe.length >= 6) return { ok: false, erreur: 'pleine' };
    if (!copie) return { ok: false, erreur: 'sansCopie' };
    const [x] = this.pc.splice(k, 1);
    this.pcLibres++;
    this.equipe.push({ pk: copie, cle, espece: 0, niveau: 0, pv: 1, pvMax: 1, ko: false, oeuf: false, surnom: '' });
    this.revenus.push(cle);
    return { ok: true, boite: x.boite, case: x.case };
  }

  // ---- pour les tests -------------------------------------------------------------------------------------------------
  /** Le combat finit : la ROM rend l'état du Pokémon prêté. */
  finirPret({ ko = false, pv = 10, pvMax = 40, statut = 0, pp = [5, 5, 5, 5] } = {}) {
    this.retour = { etat: 'fini', emplacement: 1, mode: 0, ko, pv: ko ? 0 : pv, pvMax, statut, pp };
  }
  entrerPret() {
    if (this.retour) this.retour.etat = 'entre';
  }
  refuserPret() {
    if (this.retour) this.retour.etat = 'refuse';
  }
}
