// Mode « Ensemble » : le protocole, le délai de l'Appel à un ami (horloge réelle, ×4, pause), l'Appel à un ami de bout en
// bout (succès, refus, pas de réponse, délai, K.O. → morts), le Pacte de résurrection (vote à trois, une fois par badge),
// le concentrateur de l'application avec le vrai Soul Link du document de la partie.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const ROOT = new URL('../', import.meta.url).href;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '/vendor/htm-preact.mjs') return next(ROOT + 'node_modules/htm/preact/standalone.module.js', ctx);
    return spec.startsWith('/shared/') ? next(ROOT + spec.slice(1), ctx) : next(spec, ctx);
  },
});
const E = await import('../shared/ensemble.mjs');
const PK = await import('../shared/ensemble-pk.mjs');
const { AppelDesk } = await import('../shared/ensemble-appel.mjs');
const { PacteDesk } = await import('../shared/ensemble-pacte.mjs');
const { MemoireFactice } = await import('../shared/ensemble-mem.mjs');
const { encryptPK4 } = await import('../shared/gen4save.mjs');
const { RunDoc } = await import('../web/lib/doc.mjs');
const Hub = await import('../web/lib/ensemble.mjs');
const R = await import('../web/lib/run.mjs');

const { ENS } = E;

// ---- outils ------------------------------------------------------------------------------------------------------------

/** Un Pokémon d'équipe de 236 octets (chiffré, somme de contrôle juste). */
function mkPk({ pid = 0x12345678, tid = 100, sid = 200, espece = 25, niveau = 20, pv = 50, pvMax = 50, pp = [25, 20, 15, 10], statut = 0, oeuf = false } = {}) {
  const d = new Uint8Array(PK.PK_TAILLE);
  const w16 = (o, v) => { d[o] = v & 0xff; d[o + 1] = (v >> 8) & 0xff; };
  const w32 = (o, v) => { w16(o, v & 0xffff); w16(o + 2, v >>> 16); };
  w32(0, pid); w16(PK.PK.espece, espece); w16(PK.PK.tid, tid); w16(PK.PK.sid, sid);
  w16(0x28, 33); w16(0x2a, 45); w16(0x2c, 0); w16(0x2e, 0);
  pp.forEach((v, i) => { d[PK.PK.pp + i] = v; });
  if (oeuf) w32(PK.PK.iv, 1 << 30);
  w32(PK.PK.statut, statut); d[PK.PK.niveau] = niveau; w16(PK.PK.pv, pv); w16(PK.PK.pvMax, pvMax);
  return encryptPK4(d);
}
const membre = (pk) => { const l = PK.lirePk(pk); return { cle: l.cle, espece: l.espece, niveau: l.niveau, pv: l.pv, pvMax: l.pvMax, ko: l.ko, oeuf: l.oeuf, surnom: '', pk }; };

/** Un document minimal (get / set / scan). */
function docFactice() {
  const m = new Map();
  return { m, get: (k, d = undefined) => (m.has(k) ? m.get(k) : d), set: (k, v) => (v === null ? m.delete(k) : m.set(k, v)), scan: (p) => Object.fromEntries([...m].filter(([k]) => k.startsWith(p)).map(([k, v]) => [k.slice(p.length), v])) };
}
/** Un Soul Link factice : des zones, qui sont mortes ou vivantes. */
function liensFactices(zones = {}, cles = {}) {
  const l = {
    etat: { ...zones }, // area → morte (bool)
    cles, // `${area}:${slot}` → cle
    morts: [], revivres: [],
    zones: () => Object.entries(l.etat).map(([area, morte]) => ({ area, morte })),
    cleDe: (a, s) => l.cles[`${a}:${s}`] || null,
    zoneDeCle: (s, c) => Object.entries(l.cles).find(([k, v]) => k.endsWith(`:${s}`) && v === c)?.[0].split(':')[0] || null,
    mourir: (area, o) => { if (l.etat[area]) return false; l.etat[area] = true; l.morts.push({ area, ...o }); return true; },
    revivre: (area) => { l.etat[area] = false; l.revivres.push(area); },
  };
  return l;
}
const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** Des bureaux branchés les uns sur les autres : `flush` livre les messages en attente. */
function reseau(creer, slots = ['p1', 'p2', 'p3']) {
  const file = [];
  const bureaux = {};
  const horloge = { t: 1_000_000 };
  for (const s of slots) bureaux[s] = creer(s, (m) => file.push({ ...m, from: s }), () => horloge.t);
  const flush = async (perdre = () => false) => {
    while (file.length) {
      const m = file.shift();
      if (perdre(m)) continue;
      for (const s of slots) if (s !== m.from && (!m.to || m.to === s)) await bureaux[s].receive(m);
      await wait(0);
    }
  };
  return { bureaux, file, flush, horloge, avancer: async (ms) => { horloge.t += ms; for (const b of Object.values(bureaux)) await b.tick(); await flush(); } };
}

// ---- le protocole -------------------------------------------------------------------------------------------------------

test('la position : envoyée et relue, tout ce qui sort des bornes est refusé', () => {
  const p = { carte: 321, x: 40, z: 12, y: 3, direction: 2, avatar: 1, sexe: 1 };
  assert.deepEqual(E.unpackPos(E.packPos(p)), p);
  assert.equal(E.unpackPos({ ...E.packPos(p), m: 70000 }), null);
  assert.equal(E.unpackPos({ ...E.packPos(p), d: 9 }), null);
  assert.equal(E.unpackPos({ ...E.packPos(p), g: 3 }), null);
  assert.equal(E.unpackPos({ ...E.packPos(p), t: 'tg' }), null);
  assert.equal(E.posKey(p), E.posKey({ ...p }));
  assert.notEqual(E.posKey(p), E.posKey({ ...p, x: 41 }));
});

test('les badges : 16 bits plus la Ligue ; le minimum des coéquipiers et les badges communs', () => {
  const b = { johto: 0b00000111, kanto: 0b00000001, ligue: 0 };
  const m = E.packBadges(b);
  assert.equal(m.b, 0x0107);
  assert.deepEqual(E.unpackBadges(m), b);
  assert.equal(E.unpackBadges({ ...m, b: 0x10000 }), null);
  assert.equal(E.nbBadges(b), 4);
  const autres = [{ johto: 0xff, kanto: 3, ligue: 1 }, { johto: 0b1111, kanto: 0xff, ligue: 1 }];
  assert.deepEqual(E.minimaEquipe(autres, 2), { johto: 4, kanto: 2, ligue: 1 });
  assert.deepEqual(E.minimaEquipe([autres[0]], 2), { johto: 0, kanto: 0, ligue: 0 }, 'un coéquipier inconnu : la porte reste fermée');
  assert.equal(E.badgesCommuns([b, { johto: 0xff, kanto: 0, ligue: 0 }, { johto: 1, kanto: 0, ligue: 0 }]), 1);
});

test('le Pokémon prêté : vérifié à l’arrivée (octets, clé, bornes)', () => {
  const pk = mkPk();
  const l = PK.lirePk(pk);
  const ok = E.packOk({ id: 'abcdef12', to: 'p1', pk: PK.pkEnBase64(pk), cle: l.cle, area: 'm4-5', espece: l.espece, niveau: l.niveau, surnom: 'Pika' });
  const u = E.unpackOk(ok);
  assert.equal(u.espece, 25);
  assert.deepEqual(PK.pkDeBase64(u.pk), pk);
  assert.equal(E.unpackOk({ ...ok, pk: ok.pk.slice(1) }), null);
  assert.equal(E.unpackOk({ ...ok, cle: 'zz' }), null);
  assert.equal(E.unpackOk({ ...ok, lv: 101 }), null);
  assert.equal(E.unpackOk({ ...ok, area: '../x y' }), null);
  assert.equal(PK.pkDeBase64('pas du base64'), null);
  assert.ok(PK.pkValide(pk));
  const casse = pk.slice(); casse[100] ^= 0xff;
  assert.ok(!PK.pkValide(casse), 'somme de contrôle fausse');
  assert.deepEqual(E.unpackRetour({ ko: 0, pv: 12, pm: 50, st: 0, pp: [1, 2, 3, 4] }), { ko: false, pv: 12, pvMax: 50, statut: 0, pp: [1, 2, 3, 4] });
  assert.equal(E.unpackRetour({ ko: 0, pv: 12, pm: 50, st: 0, pp: [1, 2, 3] }), null);
});

test('l’état de retour sur la copie d’origine : PV, PP, altération – jamais plus que ce qu’il y avait', () => {
  const pk = mkPk({ pv: 50, pvMax: 50, pp: [25, 20, 15, 10], niveau: 20 });
  const apres = PK.lirePk(PK.appliquerEtatPk(pk, { pv: 17, statut: 4, pp: [20, 99, 0, 10] }));
  assert.deepEqual([apres.pv, apres.statut, apres.pp, apres.niveau, apres.valide], [17, 4, [20, 20, 0, 10], 20, true]);
  assert.equal(PK.lirePk(PK.appliquerEtatPk(pk, { pv: 999 })).pv, 50, 'jamais au-delà des PV max');
  assert.equal(PK.lirePk(PK.appliquerEtatPk(pk, { pv: 0 })).ko, true);
});

// ---- le délai de l'appel -----------------------------------------------------------------------------------------------

function horlogeDeTest({ reste = null } = {}) {
  const s = { t: 0, pret: true, pause: false, images: 0, vitesse: 1, garde: reste };
  const h = new E.HorlogeAppel({
    now: () => s.t,
    source: () => ({ pret: s.pret, pause: s.pause, images: s.images }),
    charger: () => s.garde,
    enregistrer: (ms) => { s.garde = ms; },
  });
  /** `sec` secondes réelles : une image par tick de 1 s × la vitesse. */
  const jouer = (sec) => { for (let i = 0; i < sec; i++) { s.t += 1000; s.images += 60 * s.vitesse; h.tick(); } };
  return { s, h, jouer };
}

test('le délai : 15 minutes réelles ; l’accélération × 4 ne le raccourcit pas', () => {
  const x = horlogeDeTest();
  assert.ok(x.h.disponible(), 'un premier appel est possible tout de suite');
  x.h.tick();
  x.h.demarrer();
  assert.ok(!x.h.disponible());
  assert.equal(x.h.restant(), 15 * 60000);
  x.s.vitesse = 4; // le jeu avance quatre fois plus vite
  x.jouer(10 * 60);
  assert.equal(x.h.restant(), 5 * 60000, '10 minutes réelles passées, pas 40');
  x.jouer(5 * 60 - 1);
  assert.ok(!x.h.disponible());
  x.jouer(1);
  assert.ok(x.h.disponible());
});

test('le délai : ni en pause, ni jeu pas prêt, ni images figées, ni veille de l’ordinateur', () => {
  const x = horlogeDeTest();
  x.h.tick();
  x.h.demarrer();
  x.s.pause = true;
  x.jouer(120);
  assert.equal(x.h.restant(), 15 * 60000, 'pause');
  x.s.pause = false;
  x.s.pret = false;
  x.jouer(120);
  assert.equal(x.h.restant(), 15 * 60000, 'émulateur pas prêt');
  x.s.pret = true;
  for (let i = 0; i < 120; i++) { x.s.t += 1000; x.h.tick(); } // (le compteur d'images ne bouge pas)
  assert.equal(x.h.restant(), 15 * 60000, 'fenêtre figée');
  x.jouer(30);
  assert.equal(x.h.restant(), 15 * 60000 - 30000);
  x.s.t += 3 * 3600 * 1000; // l'ordinateur dort 3 heures
  x.s.images += 60;
  x.h.tick();
  assert.ok(x.h.restant() > 15 * 60000 - 30000 - 3000, 'au plus quelques secondes pour un trou');
});

test('le délai est gardé dans la partie et survit à un redémarrage ; annuler le rend', () => {
  const x = horlogeDeTest();
  x.h.tick();
  x.h.demarrer();
  x.jouer(100);
  const garde = x.s.garde;
  assert.ok(garde > 0 && garde <= 15 * 60000);
  const y = horlogeDeTest({ reste: garde });
  assert.ok(y.h.restant() > 14 * 60000 - 100000 && y.h.restant() <= garde, 'le temps restant est repris');
  assert.ok(!y.h.disponible());
  // un prêt qui n'a pas eu lieu : le délai redevient ce qu'il était
  const z = horlogeDeTest({ reste: 0 });
  z.h.tick();
  z.h.demarrer();
  z.h.annuler();
  assert.ok(z.h.disponible());
  assert.equal(z.s.garde, 0);
});

// ---- l'appel à un ami --------------------------------------------------------------------------------------------------

const PK_AMI = mkPk({ pid: 0xaabbccdd, espece: 133, niveau: 30, pv: 80, pvMax: 90, pp: [10, 10, 10, 10] });
const PK_AUTRE = mkPk({ pid: 0x11112222, espece: 6, niveau: 28, pv: 70, pvMax: 70 });

function monde({ equipeAmi = [PK_AMI, PK_AUTRE], combatAppelant = 2, resteHorloge = 0 } = {}) {
  const doc = docFactice();
  const liens = liensFactices({ 'm4-5': false }, { 'm4-5:p2': PK.lirePk(PK_AMI).cle });
  const mems = {
    p1: new MemoireFactice({ combat: combatAppelant }),
    p2: new MemoireFactice({ combat: 0, equipe: equipeAmi.map(membre) }),
    p3: new MemoireFactice({ combat: 0, equipe: [PK_AUTRE].map(membre) }),
  };
  const horloges = {};
  const src = { t: 0, images: 0 };
  const net = reseau((slot, send, now) => {
    const horloge = new E.HorlogeAppel({
      now, source: () => ({ pret: true, pause: false, images: src.images }), charger: () => (slot === 'p1' ? resteHorloge : 0),
      enregistrer: (ms) => doc.set(`ens:cd:${slot}`, ms),
    });
    horloges[slot] = horloge;
    const ledger = {
      prets: () => Object.entries(doc.scan('ens:pret:')), pret: (id) => doc.get(`ens:pret:${id}`, null), ecrirePret: (id, r) => doc.set(`ens:pret:${id}`, r),
      retour: (id) => doc.get(`ens:ret:${id}`, null), ecrireRetour: (id, r) => doc.set(`ens:ret:${id}`, r),
    };
    return new AppelDesk({ me: slot, send, now, mem: mems[slot], horloge, ledger, liens, actif: () => true, presents: () => true });
  });
  return { doc, liens, mems, horloges, ...net, src };
}

test('appel : de bout en bout, l’ami prête, le prêté rentre avec ses PV et ses PP, sans expérience', async () => {
  const w = monde();
  const a = w.bureaux.p1;
  const f = w.bureaux.p2;
  assert.equal(a.pourquoi(), null);
  const g = a.appeler('p2');
  assert.equal(g.phase, 'demande');
  await w.flush();
  assert.equal(f.entrant.phase, 'offre');
  assert.deepEqual(f.eligibles().map((x) => x.index), [0, 1]);
  assert.equal(f.eligibles()[0].area, 'm4-5', 'son lien Soul Link est connu');
  // l'ami choisit le premier : il quitte son équipe (il ne peut plus s'en servir)
  assert.deepEqual(await f.repondre(g.id, 0), { ok: true });
  assert.equal(w.mems.p2.equipe.length, 1);
  assert.equal(w.doc.get(`ens:pret:${g.id}`).state, 'lent', 'la copie d’origine est dans la partie avant tout');
  await w.flush();
  assert.equal(a.sortant.phase, 'pret');
  assert.deepEqual(w.mems.p1.deposes[0], PK_AMI);
  assert.ok(!w.horloges.p1.disponible(), 'le délai démarre à l’acceptation');
  // le combat se termine : l'état revient
  w.mems.p1.entrerPret();
  await a.tick();
  w.mems.p1.finirPret({ pv: 33, pvMax: 90, statut: 0, pp: [4, 9, 10, 10] });
  await a.tick();
  assert.equal(a.sortant.end, 'done');
  assert.equal(w.mems.p1.acquittements, 1);
  assert.equal(w.doc.get(`ens:ret:${g.id}`).pv, 33);
  await w.flush();
  // chez l'ami : au prochain moment sûr
  w.mems.p2.sur = false;
  await f.tick();
  assert.equal(w.mems.p2.restitues.length, 0, 'pas hors d’un moment sûr');
  w.mems.p2.sur = true;
  await f.tick();
  const rendu = PK.lirePk(w.mems.p2.restitues[0]);
  assert.deepEqual([rendu.pv, rendu.pp, rendu.niveau, rendu.espece, rendu.valide], [33, [4, 9, 10, 10], 30, 133, true]);
  assert.equal(w.doc.get(`ens:pret:${g.id}`).state, 'done');
  assert.equal(w.liens.morts.length, 0);
  assert.equal(f.pretsOuverts().length, 0);
});

test('appel : seulement en combat de dresseur, un seul à la fois, et pas avant la fin du délai', async () => {
  const w = monde({ combatAppelant: 1 });
  const a = w.bureaux.p1;
  assert.equal(a.pourquoi(), 'dresseur', 'combat sauvage');
  assert.deepEqual(a.appeler('p2'), { error: 'dresseur' });
  w.mems.p1.combat = 0;
  assert.equal(a.pourquoi(), 'dresseur', 'pas de combat');
  w.mems.p1.combat = 2;
  assert.equal(a.pourquoi(), null);
  const w2 = monde({ resteHorloge: 5 * 60000 });
  assert.equal(w2.bureaux.p1.pourquoi(), 'delai');
  assert.deepEqual(w2.bureaux.p1.appeler('p2'), { error: 'delai' });
  assert.ok(a.appeler('p2').id);
  assert.deepEqual(a.appeler('p3'), { error: 'occupe' });
  assert.deepEqual(a.appeler('p1'), { error: 'self' });
});

test('appel : l’ami refuse – ou est en combat (refusé d’office) – et le délai n’est pas consommé', async () => {
  const w = monde();
  const a = w.bureaux.p1;
  const f = w.bureaux.p2;
  let g = a.appeler('p2');
  await w.flush();
  await f.repondre(g.id, null);
  await w.flush();
  assert.equal(a.sortant.end, 'declined');
  assert.ok(w.horloges.p1.disponible(), 'refus : délai intact');
  assert.equal(w.mems.p2.equipe.length, 2, 'rien n’a quitté l’équipe de l’ami');
  // l'ami est en combat : refusé d'office, sans fenêtre
  w.mems.p2.combat = 1;
  a.sortant = null;
  g = a.appeler('p2');
  await w.flush();
  assert.equal(f.entrant.phase, 'declined', 'l’offre précédente reste, mais aucune nouvelle');
  assert.equal(a.sortant.end, 'refused');
  assert.equal(a.sortant.why, 'combat');
  assert.ok(w.horloges.p1.disponible());
  // il entre en combat PENDANT que la fenêtre est ouverte
  w.mems.p2.combat = 0;
  f.entrant = null;
  a.sortant = null;
  g = a.appeler('p2');
  await w.flush();
  assert.equal(f.entrant.phase, 'offre');
  w.mems.p2.combat = 2;
  await w.avancer(500);
  assert.equal(a.sortant.why, 'combat');
  // un seul Pokémon en équipe : il ne prête pas son dernier
  const w3 = monde({ equipeAmi: [PK_AMI] });
  w3.bureaux.p1.appeler('p2');
  await w3.flush();
  assert.equal(w3.bureaux.p1.sortant.why, 'noteam');
});

test('appel : pas de réponse en 30 s = échec, sans consommer le délai ; une réponse trop tardive est rendue', async () => {
  const w = monde();
  const a = w.bureaux.p1;
  const f = w.bureaux.p2;
  const g = a.appeler('p2');
  await w.flush();
  await w.avancer(ENS.appel.askMs - 1000);
  assert.equal(a.sortant.phase, 'demande');
  // l'ami n'a pas répondu : côté ami la fenêtre expire à 30 s
  await w.avancer(1500);
  assert.equal(f.entrant.end, 'expired');
  await w.avancer(ENS.appel.graceMs);
  assert.equal(a.sortant.end === 'refused' || a.sortant.end === 'expired', true);
  assert.ok(w.horloges.p1.disponible(), 'délai intact');
  assert.deepEqual(await f.repondre(g.id, 0), { error: 'expire' });
  assert.equal(w.mems.p2.equipe.length, 2);
  // un c-ok qui arrive après l'abandon : l'appelant dit « trop tard », l'ami reprend son Pokémon
  const w2 = monde();
  const a2 = w2.bureaux.p1;
  const f2 = w2.bureaux.p2;
  const g2 = a2.appeler('p2');
  await w2.flush();
  await f2.repondre(g2.id, 0);
  assert.equal(w2.mems.p2.equipe.length, 1);
  a2.annuler(); // (l'appelant s'est lassé juste avant)
  await w2.flush();
  assert.equal(w2.mems.p1.deposes.length, 0, 'rien n’a été déposé');
  await f2.tick();
  assert.equal(w2.mems.p2.restitues.length, 1, 'l’ami a repris sa copie d’origine, telle quelle');
  assert.deepEqual(w2.mems.p2.restitues[0], PK_AMI);
  assert.ok(w2.horloges.p1.disponible());
});

test('appel : le dépôt est impossible ou la ROM refuse (combat fini) : l’ami reprend son Pokémon, le délai est rendu', async () => {
  const w = monde();
  w.mems.p1.echecs.add('deposer');
  const a = w.bureaux.p1;
  const f = w.bureaux.p2;
  const g = a.appeler('p2');
  await w.flush();
  await f.repondre(g.id, 0);
  await w.flush();
  assert.equal(a.sortant.end, 'echec');
  assert.equal(a.sortant.why, 'ecriture');
  assert.ok(w.horloges.p1.disponible());
  await f.tick();
  assert.equal(w.mems.p2.restitues.length, 1);
  // la ROM refuse après le dépôt
  const w2 = monde();
  const a2 = w2.bureaux.p1;
  const g2 = a2.appeler('p2');
  await w2.flush();
  await w2.bureaux.p2.repondre(g2.id, 1);
  await w2.flush();
  assert.ok(!w2.horloges.p1.disponible());
  w2.mems.p1.refuserPret();
  await a2.tick();
  await w2.flush();
  assert.equal(a2.sortant.why, 'refus');
  assert.ok(w2.horloges.p1.disponible(), 'prêt qui n’a pas eu lieu : délai rendu');
  await w2.bureaux.p2.tick();
  assert.deepEqual(w2.mems.p2.restitues[0], PK_AUTRE);
});

test('appel : le prêté meurt – mort explicite chez l’ami et de tout son lien, redite sans doublon', async () => {
  const w = monde();
  const a = w.bureaux.p1;
  const f = w.bureaux.p2;
  const g = a.appeler('p2');
  await w.flush();
  await f.repondre(g.id, 0);
  await w.flush();
  w.mems.p1.finirPret({ ko: true, pvMax: 90, statut: 0, pp: [3, 3, 3, 3] });
  await a.tick();
  await w.flush();
  assert.equal(w.liens.morts.length, 1, 'le lien est mort (une seule fois, l’appelant puis l’ami le redisent sans effet)');
  assert.equal(w.liens.morts[0].area, 'm4-5');
  assert.equal(w.liens.morts[0].slot, 'p2', 'c’est le Pokémon de l’ami qui est mort');
  await f.tick();
  const rendu = PK.lirePk(w.mems.p2.restitues[0]);
  assert.equal(rendu.ko, true, 'il rentre à 0 PV : il est mort chez son dresseur');
  assert.equal(w.liens.morts.length, 1);
  assert.ok(f.pretsOuverts().length === 0);
});

test('appel : l’application de l’ami redémarre pendant le prêt – la copie d’origine revient quand même', async () => {
  const w = monde();
  const a = w.bureaux.p1;
  const f = w.bureaux.p2;
  const g = a.appeler('p2');
  await w.flush();
  await f.repondre(g.id, 0);
  await w.flush();
  // l'ami ferme et rouvre SoulDew : un nouveau bureau, le même document
  const f2 = new AppelDesk({ me: 'p2', send: () => {}, now: () => w.horloge.t, mem: w.mems.p2, horloge: w.horloges.p2, actif: () => true, presents: () => true,
    ledger: f.ledger, liens: w.liens });
  f2.restore();
  assert.equal(f2.pretsOuverts().length, 1);
  // l'appelant redémarre aussi : son prêt en cours est retrouvé dans le document
  const a2 = new AppelDesk({ me: 'p1', send: () => {}, now: () => w.horloge.t, mem: w.mems.p1, horloge: w.horloges.p1, actif: () => true, presents: () => true,
    ledger: a.ledger, liens: w.liens });
  a2.restore();
  assert.equal(a2.sortant.phase, 'pret');
  w.mems.p1.finirPret({ pv: 7, pvMax: 90, pp: [1, 1, 1, 1] });
  await a2.tick();
  assert.equal(a2.sortant.end, 'done');
  await f2.tick();
  assert.equal(PK.lirePk(w.mems.p2.restitues[0]).pv, 7, 'le retour est lu dans la partie même sans le message');
  // et un prêt jamais rendu : au bout de 30 minutes l'ami reprend sa copie d'origine
  const w3 = monde();
  const g3 = w3.bureaux.p1.appeler('p2');
  await w3.flush();
  await w3.bureaux.p2.repondre(g3.id, 0);
  await w3.flush();
  await w3.avancer(ENS.appel.pretMaxMs + 1000);
  assert.deepEqual(w3.mems.p2.restitues[0], PK_AMI);
});

test('appel : un message de n’importe qui d’autre, mal formé ou à un autre n’a aucun effet', async () => {
  const w = monde();
  const f = w.bureaux.p2;
  await f.receive({ t: 'ens', op: 'c-ask', id: 'abcdef12', to: 'p3', from: 'p1' });
  await f.receive({ t: 'ens', op: 'c-ask', id: 'x', to: 'p2', from: 'p1' });
  await f.receive({ t: 'tg', op: 'c-ask', id: 'abcdef12', to: 'p2', from: 'p1' });
  await f.receive({ t: 'ens', op: 'c-ask', id: 'abcdef12', to: 'p2', from: 'p2' });
  assert.equal(f.entrant, null);
  await f.receive({ t: 'ens', op: 'c-x', id: 'abcdef12', to: 'p2', from: 'p1' });
  await f.receive({ t: 'ens', op: 'c-ret', id: 'abcdef12', to: 'p2', from: 'p3', ko: 1, pv: 0, pm: 1, st: 0, pp: [0, 0, 0, 0] });
  assert.equal(f.pretsOuverts().length, 0);
});

// ---- le pacte ----------------------------------------------------------------------------------------------------------

function mondePacte({ badges = { p1: 2, p2: 2, p3: 3 }, zones = { 'm4-1': true, 'm4-2': false, 'm4-3': false }, utilises = 0, echecs = {} } = {}) {
  const doc = docFactice();
  for (let i = 0; i < utilises; i++) doc.set(`ens:pacte:ancien${i}xxx`, { state: 'done', n: i + 1 });
  const liens = liensFactices(zones, Object.fromEntries(['p1', 'p2', 'p3'].map((s) => [`m4-1:${s}`, `0000000${s[1]}-1-1`])));
  const mems = Object.fromEntries(['p1', 'p2', 'p3'].map((s) => [s, new MemoireFactice({ echecs: echecs[s] ? ['ranimer'] : [] })]));
  const net = reseau((slot, send, now) => new PacteDesk({
    me: slot, slots: ['p1', 'p2', 'p3'], send, now, mem: mems[slot], communs: () => Math.min(...Object.values(badges)),
    ledger: { pactes: () => Object.entries(doc.scan('ens:pacte:')), ecrirePacte: (id, r) => doc.set(`ens:pacte:${id}`, r) }, liens,
  }));
  return { doc, liens, mems, badges, ...net };
}

test('pacte : les trois d’accord – le lien mort revient, le lien sacrifié meurt, chacun relève son Pokémon', async () => {
  const w = mondePacte();
  const [p1, p2, p3] = [w.bureaux.p1, w.bureaux.p2, w.bureaux.p3];
  assert.equal(p1.disponibles(), 2);
  assert.equal(p1.pourquoi(), null);
  assert.deepEqual(p1.candidats(), { morts: ['m4-1'], vivants: ['m4-2', 'm4-3'] });
  const p = p1.proposer('m4-1', 'm4-2');
  assert.ok(p.id);
  await w.flush();
  assert.equal(p2.courant.phase, 'vote');
  p2.voter(p2.courant.id, true);
  await w.flush();
  assert.equal(p1.courant.phase, 'vote', 'il en manque un');
  assert.equal(w.liens.revivres.length, 0);
  p3.voter(p3.courant.id, true);
  await w.flush();
  await wait(5);
  await w.flush();
  assert.deepEqual(w.liens.revivres, ['m4-1']);
  assert.deepEqual(w.liens.morts.map((m) => m.area), ['m4-2']);
  assert.equal(p1.courant.end, 'done');
  assert.equal(p2.courant.end, 'done');
  assert.equal(p3.courant.end, 'done');
  for (const s of ['p1', 'p2', 'p3']) assert.equal(w.mems[s].ranimes.length, 1, `${s} a relevé son Pokémon`);
  assert.equal(w.mems.p2.ranimes[0], '00000002-1-1');
  assert.equal([...Object.values(w.doc.scan('ens:pacte:'))][0].state, 'done');
  // un badge commun = un pacte : 2 communs, 1 utilisé → 1 reste ; puis plus
  assert.equal(p1.disponibles(), 1);
});

test('pacte : un refus, un oubli (délai) ou un Pokémon impossible à relever n’change rien', async () => {
  let w = mondePacte();
  w.bureaux.p1.proposer('m4-1', 'm4-2');
  await w.flush();
  w.bureaux.p2.voter(w.bureaux.p2.courant.id, false);
  await w.flush();
  assert.equal(w.bureaux.p1.courant.end, 'echec');
  assert.equal(w.bureaux.p3.courant.end, 'echec');
  assert.equal(w.liens.revivres.length + w.liens.morts.length, 0);
  assert.equal(w.bureaux.p1.disponibles(), 2, 'un pacte refusé ne coûte rien');
  // personne ne répond
  w = mondePacte();
  w.bureaux.p1.proposer('m4-1', 'm4-2');
  await w.flush();
  await w.avancer(ENS.pacte.voteMs + 1000);
  assert.equal(w.bureaux.p1.courant.why, 'delai');
  assert.equal(w.liens.revivres.length, 0);
  // un Pokémon ne peut pas être relevé : le pacte est annulé avant tout changement
  w = mondePacte({ echecs: { p3: true } });
  w.bureaux.p1.proposer('m4-1', 'm4-2');
  await w.flush();
  w.bureaux.p2.voter(w.bureaux.p2.courant.id, true);
  w.bureaux.p3.voter(w.bureaux.p3.courant.id, true);
  await w.flush();
  await wait(5);
  await w.flush();
  assert.equal(w.bureaux.p1.courant.end, 'echec');
  assert.equal(w.bureaux.p1.courant.why, 'ranimer');
  assert.equal(w.liens.revivres.length + w.liens.morts.length, 0);
  assert.equal(w.doc.scan('ens:pacte:') && Object.keys(w.doc.scan('ens:pacte:')).length, 0);
});

test('pacte : une fois par badge commun – et pas de lien mort ou vivant à choisir, pas de pacte', async () => {
  const w0 = mondePacte({ badges: { p1: 0, p2: 3, p3: 3 } });
  assert.equal(w0.bureaux.p1.pourquoi(), 'badge', 'un joueur sans badge : pas de pacte');
  assert.deepEqual(w0.bureaux.p1.proposer('m4-1', 'm4-2'), { error: 'badge' });
  const w = mondePacte({ badges: { p1: 1, p2: 1, p3: 4 }, utilises: 1 });
  assert.equal(w.bureaux.p1.disponibles(), 0, '1 badge commun, 1 pacte déjà fait');
  assert.equal(w.bureaux.p1.pourquoi(), 'badge');
  w.badges.p1 = 2; w.badges.p2 = 5; // un badge de plus pour tous
  assert.equal(w.bureaux.p1.disponibles(), 1);
  assert.equal(w.bureaux.p2.proposer('m4-1', 'm4-1').error, 'lien', 'le même lien deux fois');
  assert.equal(w.bureaux.p2.proposer('m4-2', 'm4-3').error, 'lien', 'le lien à ramener doit être mort');
  assert.equal(mondePacte({ zones: { 'm4-2': false } }).bureaux.p1.pourquoi(), 'aucunmort');
  assert.equal(mondePacte({ zones: { 'm4-1': true } }).bureaux.p1.pourquoi(), 'aucunvivant');
  // un joueur absent : pas de proposition
  const w2 = mondePacte();
  w2.bureaux.p1.presents = (s) => s !== 'p3';
  assert.equal(w2.bureaux.p1.pourquoi(), 'absent');
});

test('pacte : un joueur à qui le pacte n’est pas valable (badges, lien) vote non d’office ; deux propositions à la fois', async () => {
  const w = mondePacte();
  w.bureaux.p3.communs = () => 0;
  w.bureaux.p1.proposer('m4-1', 'm4-2');
  await w.flush();
  assert.equal(w.bureaux.p3.courant.votes.p3, false);
  assert.equal(w.bureaux.p1.courant.end, 'echec');
  assert.equal(w.bureaux.p1.courant.why, 'badge');
  // deux proposeurs en même temps : p1 (le plus petit) l'emporte
  const x = mondePacte();
  x.bureaux.p1.proposer('m4-1', 'm4-2');
  x.bureaux.p2.proposer('m4-1', 'm4-3');
  await x.flush();
  assert.equal(x.bureaux.p1.courant.par, 'p1');
  assert.equal(x.bureaux.p2.courant.par, 'p1', 'p2 a rejoint la proposition de p1');
  assert.equal(x.bureaux.p3.courant.par, 'p1');
});

test('pacte : le proposeur s’arrête au milieu – un autre ordinateur termine les deux effets', async () => {
  const w = mondePacte();
  w.doc.set('ens:pacte:abandon1', { ret: 'm4-1', vie: 'm4-3', n: 2, par: 'p1', state: 'applying', at: w.horloge.t });
  w.bureaux.p2.reconcile();
  assert.equal(w.liens.revivres.length, 0, 'pas tout de suite : le proposeur y travaille peut-être');
  w.horloge.t += ENS.pacte.staleMs + 1000;
  w.bureaux.p2.reconcile();
  assert.deepEqual(w.liens.revivres, ['m4-1']);
  assert.deepEqual(w.liens.morts.map((m) => m.area), ['m4-3']);
  assert.equal(w.doc.get('ens:pacte:abandon1').state, 'done');
  w.bureaux.p3.reconcile();
  assert.equal(w.liens.revivres.length, 1, 'rien n’est refait');
});

// ---- le concentrateur, avec le vrai Soul Link --------------------------------------------------------------------------

const MANIFEST = { id: 'run1', game: { code: 'IPKE', system: 'nds' }, players: { p1: { name: 'Sam' }, p2: { name: 'Tim' }, p3: { name: 'Lou' } }, slots: ['p1', 'p2', 'p3'] };

function tripleHub({ actif = true, manifest = MANIFEST } = {}) {
  const MANIFEST = manifest;
  const doc = new RunDoc('t');
  doc.by = 'a';
  doc._persistSoon = () => {};
  let t = Date.now();
  const q = [];
  const hubs = {};
  const links = {};
  const mems = {};
  const src = { images: 0 };
  for (const me of MANIFEST.slots) {
    const listeners = new Set();
    const autres = MANIFEST.slots.filter((s) => s !== me);
    links[me] = {
      slot: me, others: autres, status: { partners: {} }, stopped: false, listeners,
      onWorld: (fn) => (listeners.add(fn), () => listeners.delete(fn)),
      sendWorld: (m) => (q.push({ ...m, from: me }), new Set(autres)),
      sendMessage: () => {},
    };
    mems[me] = new MemoireFactice({ position: { carte: 1, x: 10, z: 10, y: 0, direction: 1, avatar: 0, sexe: 0 }, equipe: [PK_AMI, PK_AUTRE].map(membre) });
    hubs[me] = new Hub.EnsembleHub(links[me], { doc, manifest: MANIFEST, now: () => t, actif });
    for (const x of hubs[me].timers) clearInterval(x);
    hubs[me].setMemoire(mems[me]);
    hubs[me].setSource(() => ({ pret: true, pause: false, images: src.images }));
  }
  const flush = async () => {
    while (q.length) {
      const m = q.shift();
      for (const s of MANIFEST.slots) if (s !== m.from) for (const fn of links[s].listeners) fn(m);
      await wait(0);
    }
  };
  const tick = async (ms = 500) => {
    t += ms; src.images += 30;
    for (const s of MANIFEST.slots) { hubs[s].tickPos(); hubs[s].horloge.tick(); await hubs[s].tick(); }
    await flush();
    await wait(0);
  };
  return { doc, hubs, mems, links, q, flush, tick, now: () => t };
}

test('hub : désactivé, il n’envoie rien et ne reçoit rien ; la variable de jeu l’active', async () => {
  const x = tripleHub({ actif: false });
  await x.tick();
  assert.equal(x.q.length, 0);
  assert.equal(x.hubs.p1.actif(), false);
  x.hubs.p1.setActif(null); // « la variable de jeu 0x405F » : mem.actif()
  assert.equal(x.hubs.p1.actif(), true);
  x.mems.p1.mode = false;
  assert.equal(x.hubs.p1.actif(), false);
});

test('hub : positions (≤ 10 Hz, seulement si changées), badges, coéquipiers écrits dans la zone, minimums pour les portes', async () => {
  const x = tripleHub();
  x.mems.p1.badges = { johto: 0b11, kanto: 0, ligue: 0 };
  x.mems.p2.badges = { johto: 0b111, kanto: 0, ligue: 0 };
  x.mems.p3.badges = { johto: 0b1, kanto: 0, ligue: 0 };
  await x.tick();
  await x.tick();
  const p1 = x.mems.p1;
  assert.equal(p1.coequipiers.length, 3);
  assert.deepEqual(p1.coequipiers.map((c) => [c.actif, c.carte, c.x]), [[true, 1, 10], [true, 1, 10], [false, 0, 0]], 'partie à trois : le troisième bloc reste vide');
  assert.deepEqual(p1.minima, { johto: 1, kanto: 0, ligue: 0 }, 'le minimum des deux autres : p2 (3) et p3 (1)');
  assert.deepEqual(x.mems.p3.minima, { johto: 2, kanto: 0, ligue: 0 });
  assert.equal(x.hubs.p1.communs(), 1);
  assert.ok(x.doc.get('ens:bdg:p3'), 'les badges sont gardés dans la partie');
  // immobile : pas de message de position avant le signe de vie (3 s)
  x.q.length = 0;
  await x.hubs.p1.tick();
  x.hubs.p1.tickPos();
  assert.equal(x.q.filter((m) => m.op === 'pos').length, 0);
  // il marche : un message, pas plus d'un tous les 100 ms
  x.mems.p1.position = { ...x.mems.p1.position, x: 11 };
  await x.tick(100);
  x.mems.p1.position = { ...x.mems.p1.position, x: 12 };
  const n0 = x.q.length;
  x.hubs.p1.tickPos();
  assert.equal(x.q.length, n0, 'moins de 100 ms après le précédent');
  await x.tick(500);
  await x.tick(100);
  assert.equal(x.mems.p2.coequipiers.find((c) => c.x === 12)?.actif, true);
  // p1 passe en combat : il disparaît des cartes des autres
  x.mems.p1.position = null;
  await x.tick(200);
  await x.tick(200);
  assert.equal(x.mems.p2.coequipiers.some((c) => c.actif && c.x === 12), false);
  // un message de position trafiqué est ignoré
  x.links.p2.listeners.forEach((fn) => fn({ t: 'ens', op: 'pos', v: 1, m: 1, x: -5, z: 0, h: 0, d: 0, s: 0, g: 0, from: 'p1' }));
  // un coéquipier qui se tait n'est plus montré
  await x.tick(ENS.staleMs + 1000);
});

test('hub : appel à un ami et mort du lien Soul Link dans le document de la partie (markDead, chez les trois)', async () => {
  const x = tripleHub();
  const cle = PK.lirePk(PK_AMI).cle;
  const clesAutres = { p1: '00000001-1-1', p3: '00000003-1-1' };
  const enc = (slot, key, species) => ({ species, nickname: '', level: 10, outcome: 'caught', key });
  x.doc.set('enc:m4-5:p1', enc('p1', clesAutres.p1, 16));
  x.doc.set('enc:m4-5:p2', enc('p2', cle, 133));
  x.doc.set('enc:m4-5:p3', enc('p3', clesAutres.p3, 19));
  await x.tick();
  await x.tick();
  x.mems.p1.combat = 2; // p1 se bat contre un dresseur
  await x.tick();
  const a = x.hubs.p1.appel;
  assert.equal(a.pourquoi(), null);
  assert.ok(x.hubs.p1.amis().every((f) => f.enLigne));
  const g = a.appeler('p2');
  await x.flush();
  assert.equal(x.hubs.p2.appel.entrant.phase, 'offre');
  assert.equal(x.hubs.p2.appel.eligibles()[0].area, 'm4-5');
  await x.hubs.p2.appel.repondre(g.id, 0);
  await x.flush();
  assert.equal(x.mems.p1.deposes.length, 1);
  x.mems.p1.finirPret({ ko: true, pvMax: 90, pp: [1, 1, 1, 1] });
  await x.tick();
  await x.tick();
  assert.equal(x.doc.get('pair:m4-5').state, 'dead', 'le lien est mort');
  const morts = Object.values(x.doc.scan('feed:')).filter((f) => f.type === 'death');
  assert.equal(morts.length, 1, 'une seule ligne de journal');
  assert.equal(R.pairState(x.doc, 'm4-5', MANIFEST.slots).state, 'dead');
  assert.equal(PK.lirePk(x.mems.p2.restitues[0]).ko, true);
  // le délai a démarré et est gardé dans la partie
  assert.ok(!x.hubs.p1.horloge.disponible());
  assert.ok(x.doc.get('ens:cd:p1').reste > 0);
});

test('hub : le pacte ressuscite un lien (revive) et en sacrifie un (markDead) dans le vrai document', async () => {
  const x = tripleHub();
  const enc = (key) => ({ species: 16, nickname: '', level: 10, outcome: 'caught', key });
  for (const [area, n] of [['m4-1', 1], ['m4-2', 2]]) for (const s of MANIFEST.slots) x.doc.set(`enc:${area}:${s}`, enc(`0000000${n}-1-${s[1]}`));
  x.mems.p1.badges = x.mems.p2.badges = x.mems.p3.badges = { johto: 1, kanto: 0, ligue: 0 };
  await x.tick();
  await x.tick();
  R.markDead(x.doc, MANIFEST, 'm4-1', { slot: 'p1', cause: 'test' });
  assert.equal(x.hubs.p1.communs(), 1);
  const pa = x.hubs.p1.pacte;
  assert.equal(pa.pourquoi(), null);
  assert.ok(pa.proposer('m4-1', 'm4-2').id);
  await x.flush();
  for (const s of ['p2', 'p3']) x.hubs[s].pacte.voter(x.hubs[s].pacte.courant.id, true);
  await x.flush();
  await wait(5);
  await x.flush();
  assert.equal(x.doc.get('pair:m4-1').state, 'alive');
  assert.equal(x.doc.get('pair:m4-2').state, 'dead');
  assert.equal(pa.disponibles(), 0);
  assert.equal(x.mems.p3.ranimes.length, 1);
});

// ---- la mémoire réelle, contre une fausse RAM -------------------------------------------------------------------------

const Rom = await import('../web/lib/ensemble-rom.mjs');

/** Un émulateur de papier : 4 Mo de RAM, les écritures sont immédiates. */
function ramFactice() {
  const ram = new Uint8Array(0x400000);
  const emu = {
    ready: true, ram,
    read: (a, n) => ram.slice(a - 0x02000000, a - 0x02000000 + n),
    writeChecked: async (a, b) => { ram.set(b, a - 0x02000000); return true; },
    fresh: async () => true,
  };
  const z = (off) => Rom.ZONE - 0x02000000 + off;
  const dv = new DataView(ram.buffer);
  return { emu, ram, z, dv, u32: (off, v) => (v === undefined ? dv.getUint32(z(off), true) : dv.setUint32(z(off), v, true)), u16: (off, v) => dv.setUint16(z(off), v, true), u8: (off, v) => { ram[z(off)] = v; } };
}

test('mémoire réelle : le mode, la position, les badges, l’état de combat (CONTRAT-ZONE)', async () => {
  const r = ramFactice();
  const m = Rom.creerMemoireRom(r.emu);
  assert.equal(m.actif(), false, 'sans le nombre magique, rien');
  assert.equal(m.hoteEnPlace(), false);
  assert.deepEqual(await m.annoncerHote(), { ok: true });
  assert.equal(r.u32(0), 0x31534e45);
  assert.equal(m.hoteEnPlace(), true);
  assert.equal(m.actif(), false, 'la variable 0x405F vaut 0');
  r.u32(0x28, 1);
  assert.equal(m.actif(), true);
  r.u32(0x08, 0);
  assert.equal(m.lirePosition(), null, 'hors carte');
  r.u32(0x08, 1);
  r.u16(0x0c, 321); r.u16(0x0e, 40); r.u16(0x10, 12); r.u16(0x12, 3); r.u8(0x14, 2); r.u8(0x15, 1); r.u8(0x16, 1);
  assert.deepEqual(m.lirePosition(), { carte: 321, x: 40, z: 12, y: 3, direction: 2, avatar: 1, sexe: 1 });
  r.u8(0x1c, 0b101); r.u8(0x1d, 0b11); r.u8(0x1e, 1);
  assert.deepEqual(m.lireBadges(), { johto: 5, kanto: 3, ligue: 1 });
  assert.deepEqual([m.enCombat(), m.enCombatDresseur(), m.momentSur()], [false, false, true]);
  r.u32(0x08, 4);
  assert.deepEqual([m.enCombat(), m.enCombatDresseur(), m.momentSur()], [true, false, false]);
  r.u32(0x08, 5);
  assert.deepEqual([m.enCombat(), m.enCombatDresseur()], [true, true]);
  r.emu.ready = false;
  assert.equal(m.lirePosition(), null);
  assert.equal(m.actif(), false);
});

test('mémoire réelle : coéquipiers et badges des coéquipiers écrits où le contrat les met', async () => {
  const r = ramFactice();
  const m = Rom.creerMemoireRom(r.emu);
  await m.ecrireCoequipiers([{ actif: true, avatar: 1, sexe: 0, carte: 7, x: 5, z: 6, y: 2, direction: 3 }, { actif: false }]);
  assert.equal(r.ram[r.z(0x30)], 1);
  assert.equal(r.dv.getUint16(r.z(0x30 + 4), true), 7);
  assert.equal(r.dv.getUint16(r.z(0x30 + 6), true), 5);
  assert.equal(r.dv.getUint16(r.z(0x30 + 8), true), 6);
  assert.equal(r.ram[r.z(0x30 + 12)], 3);
  assert.equal(r.dv.getUint32(r.z(0x30 + 16), true), 1, 'seq');
  assert.equal(r.ram[r.z(0x48)], 0, 'le deuxième bloc, inactif');
  await m.ecrireCoequipiers([{ actif: true, carte: 7, x: 6 }, { actif: false }]);
  assert.equal(r.dv.getUint32(r.z(0x30 + 16), true), 2, 'seq augmente à chaque écriture');
  await m.ecrireCoequipiers([{ actif: false }, { actif: false }, { actif: true, carte: 9, x: 4, z: 8 }]);
  assert.equal(r.ram[r.z(0x360)], 1, 'le troisième coéquipier (partie à quatre) est en 0x360 (contrat v2)');
  assert.equal(r.dv.getUint16(r.z(0x360 + 4), true), 9);
  assert.equal(r.dv.getUint16(r.z(0x360 + 6), true), 4);
  assert.equal(r.dv.getUint32(r.z(0x360 + 16), true), 3, 'seq du troisième bloc : il augmente à chaque écriture, même vide');
  assert.equal(r.ram[r.z(0x78)], 0, 'rien d’écrit entre les blocs 2 et 3 (appel)');
  await m.ecrireBadgesEquipe({ johto: 4, kanto: 1, ligue: 1 });
  assert.deepEqual([...r.ram.slice(r.z(0x60), r.z(0x60) + 4)], [4, 1, 1, 0]);
});

test('mémoire réelle : le Pokémon prêté de l’appelant, de la demande au retour lu (numéros de séquence)', async () => {
  const r = ramFactice();
  const m = Rom.creerMemoireRom(r.emu);
  r.u32(0x08, 5);
  assert.equal(m.lireRetourPret(), null);
  assert.deepEqual(await m.deposerPokemonPrete(PK_AMI), { ok: true });
  assert.deepEqual([...r.ram.slice(r.z(0x80), r.z(0x80) + 236)], [...PK_AMI]);
  assert.equal(r.u32(0x70), 1, 'seq_demande');
  assert.equal(m.lireRetourPret().etat, 'attente');
  r.u8(0x78, 2); r.u8(0x79, 3);
  assert.equal(m.lireRetourPret().etat, 'entre');
  // le combat finit : la ROM remplit le retour, puis seq_fait
  r.u16(0x344, 33); r.u16(0x346, 90); r.u32(0x348, 5);
  [4, 9, 10, 10].forEach((v, i) => r.u8(0x34c + i, v));
  r.u8(0x350, 0);
  r.u8(0x78, 3); r.u32(0x74, 1);
  assert.deepEqual(m.lireRetourPret(), { etat: 'fini', emplacement: 3, mode: 0, ko: false, pv: 33, pvMax: 90, statut: 5, pp: [4, 9, 10, 10] });
  r.u8(0x350, 1); r.u16(0x344, 0);
  assert.equal(m.lireRetourPret().ko, true);
  await m.acquitterRetourPret();
  assert.equal(m.lireRetourPret(), null, 'lu une fois, oublié (même après un redémarrage de SoulDew)');
  // un prêt refusé ; hors combat de dresseur, la mémoire ne dépose rien
  r.u32(0x08, 1);
  assert.deepEqual(await m.deposerPokemonPrete(PK_AMI), { ok: false, erreur: 'pasdresseur' });
  r.u32(0x08, 5);
  await m.deposerPokemonPrete(PK_AMI);
  r.u8(0x78, 4);
  assert.equal(m.lireRetourPret().etat, 'attente', 'un état 4 dont seq_fait n’est pas la demande en cours est celui d’avant');
  r.u32(0x74, r.u32(0x70)); // la ROM : seq_fait = seq_demande
  assert.equal(m.lireRetourPret().etat, 'refuse');
});

test('mémoire réelle : l’équipe de l’ami (hors contrat) – réserver, restituer, relever', async () => {
  const r = ramFactice();
  const m = Rom.creerMemoireRom(r.emu);
  const base = 0x02300000;
  r.dv.setUint32(Rom.EQUIPE.pointeur - 0x02000000, base, true);
  const mets = (pks) => { r.dv.setUint32(base - 0x02000000 + Rom.EQUIPE.nombre, pks.length, true); pks.forEach((pk, i) => r.ram.set(pk, base - 0x02000000 + Rom.EQUIPE.premier + i * 236)); };
  const KO = mkPk({ pid: 0x33334444, pv: 0, pvMax: 60, statut: 3 });
  mets([PK_AMI, PK_AUTRE, KO]);
  r.u32(0x08, 1);
  assert.deepEqual(m.lireEquipe().map((x) => [x.index, x.espece, x.ko]), [[0, 133, false], [1, 6, false], [2, 25, true]]);
  const res = await m.reserverPokemon(0);
  assert.deepEqual([res.ok, [...res.pk]], [true, [...PK_AMI]]);
  assert.deepEqual(m.lireEquipe().map((x) => x.espece), [6, 25], 'le Pokémon n’est plus dans l’équipe');
  assert.deepEqual(await m.reserverPokemon(9), { ok: false, erreur: 'absent' });
  r.u32(0x08, 5);
  assert.equal((await m.reserverPokemon(0)).erreur, 'unsafe', 'pas en plein combat');
  r.u32(0x08, 1);
  assert.deepEqual(await m.restituerPokemon(PK_AMI), { ok: true });
  assert.deepEqual(m.lireEquipe().map((x) => x.espece), [6, 25, 133]);
  assert.deepEqual(await m.restituerPokemon(PK_AMI), { ok: true }, 'rejoué : pas de doublon');
  assert.equal(m.lireEquipe().length, 3);
  // relever : PV pleins, altération ôtée
  assert.deepEqual(await m.ranimer(PK.lirePk(KO).cle), { ok: true, revenu: true });
  const l = m.lireEquipe().find((x) => x.espece === 25);
  assert.deepEqual([l.pv, l.ko], [60, false]);
  assert.equal(PK.lirePk(m.lireEquipe().find((x) => x.espece === 25).pk).statut, 0);
  assert.deepEqual(await m.ranimer('00000000-1-1'), { ok: true }, 'pas dans l’équipe : rien à faire');
  // équipe pleine : la restitution attend
  mets([PK_AUTRE, PK_AUTRE, PK_AUTRE, PK_AUTRE, PK_AUTRE, PK_AUTRE]);
  assert.equal((await m.restituerPokemon(PK_AMI)).erreur, 'pleine');
  // une structure qui bouge (somme de contrôle fausse) : on ne touche à rien
  assert.equal(m.lireEquipe().length, 6);
  r.ram[base - 0x02000000 + Rom.EQUIPE.premier + 100] ^= 0xff;
  assert.equal(m.lireEquipe().length, 6, 'une lecture ratée rend la dernière lecture juste, si elle est toute fraîche (le jeu relit l’équipe à chaque image)');
  m.derniere = null;
  assert.deepEqual(m.lireEquipe(), []);
});

test('mémoire réelle : le sprite d’un coéquipier est toujours de la liste blanche, distinct d’un joueur à l’autre, jamais changé', async () => {
  const r = ramFactice();
  const m = Rom.creerMemoireRom(r.emu);
  const lire = (i) => r.ram[r.z(0x30 + i * 24 + 2)] | (r.ram[r.z(0x30 + i * 24 + 3)] << 8);
  const co = (slot, extra = {}) => ({ actif: true, slot, carte: 5, x: 1, z: 2, y: 0, direction: 1, avatar: 2, sexe: 1, ...extra });
  await m.ecrireCoequipiers([co('p2'), co('p3')]);
  const a = [lire(0), lire(1)];
  assert.ok(a.every((s) => Rom.SPRITES_SURS.includes(s)));
  assert.notEqual(a[0], a[1]);
  await m.ecrireCoequipiers([co('p2', { avatar: 0, sexe: 0, x: 9 }), co('p3', { avatar: 1 })]);
  assert.deepEqual([lire(0), lire(1)], a, 'ni l’avatar (vélo, surf) ni le sexe ne changent le sprite');
  await m.ecrireCoequipiers([co('p2', { sprite: 27 }), co('p3', { sprite: 4 })]);
  assert.equal(lire(0), a[0], 'un numéro hors liste blanche (27 bloque le jeu) est ignoré');
  assert.equal(lire(1), 4);
});

test('mémoire réelle : l’émulateur vit dans un iframe (autre royaume) : ses tableaux sont recopiés, l’équipe de l’ami reste lisible', async () => {
  const vm = await import('node:vm');
  const r = ramFactice();
  const base = 0x02300000;
  r.dv.setUint32(Rom.EQUIPE.pointeur - 0x02000000, base, true);
  r.dv.setUint32(base - 0x02000000 + Rom.EQUIPE.nombre, 1, true);
  r.ram.set(PK_AMI, base - 0x02000000 + Rom.EQUIPE.premier);
  // un `read` qui rend des Uint8Array d'un autre contexte V8, comme celui de l'iframe du lecteur
  const autre = (a, n) => vm.runInNewContext('(b) => Uint8Array.from(b)')(r.ram.slice(a - 0x02000000, a - 0x02000000 + n));
  assert.equal(autre(0x02000000, 4) instanceof Uint8Array, false, 'le piège est bien posé');
  const m = Rom.creerMemoireRom({ ...r.emu, read: autre });
  assert.equal(m.lireEquipe().length, 1);
  assert.equal(typeof m.lireEquipe()[0].espece, 'number');
});

test('parties de 2 et de 4 joueurs : coéquipiers, minimums des portes, badges communs', async () => {
  for (const slots of [['p1', 'p2'], ['p1', 'p2', 'p3', 'p4']]) {
    const noms = { p1: 'Sam', p2: 'Tim', p3: 'Lou', p4: 'Noa' };
    const players = Object.fromEntries(slots.map((s) => [s, { name: noms[s] }]));
    const x = tripleHub({ manifest: { ...MANIFEST, players, slots } });
    const n = { p1: 0b11, p2: 0b111, p3: 0b1, p4: 0b1111 };
    for (const s of slots) x.mems[s].badges = { johto: n[s], kanto: 0, ligue: 0 };
    await x.tick();
    await x.tick();
    const p1 = x.mems.p1;
    assert.equal(p1.coequipiers.length, 3);
    assert.deepEqual(p1.coequipiers.map((c) => c.actif), [0, 1, 2].map((i) => i < slots.length - 1), `${slots.length} joueurs`);
    const attendu = slots.length === 2 ? 3 : 1; // à deux : p2 seul ; à quatre : le plus petit de p2, p3, p4
    assert.deepEqual(p1.minima, { johto: attendu, kanto: 0, ligue: 0 });
    assert.equal(x.hubs.p1.communs(), slots.length === 2 ? 2 : 1);
    const sprites = slots.map((s) => x.mems.p1.coequipiers.find((c) => c.slot === s)?.sprite).filter(Boolean);
    assert.equal(new Set(sprites).size, sprites.length, 'un sprite différent par joueur');
  }
});

// ---- le cimetière en direct : les morts du Soul Link vont au PC, sans fermer le jeu --------------------------------------

const { encryptPK4: chiffrerPk } = await import('../shared/gen4save.mjs');
const CASE_VIDE = chiffrerPk(new Uint8Array(136));

/**
 * Une RAM de jeu avec l'équipe, le PC (30 boîtes vides) et, si `fenetre`, le défaut mesuré dans DeSmuME : le jeu relit chaque
 * Pokémon de l'équipe à chaque image, donc une image sur deux le Pokémon n°1 se lit « à moitié chiffré » (somme de contrôle
 * fausse), et ce qu'on écrit pendant ce temps-là l'abîme pour de bon. `step` avance d'une image (l'émulateur reste arrêté ensuite).
 */
function ramPc({ fenetre = false, equipe = [], sure = true, indexFenetre = 1, toujours = false, queue = false, rom = false } = {}) {
  const [z0, z1] = queue ? [150, 160] : [100, 110]; // l'octet abîmé : la fin de la structure (le début est alors encore juste) ou le début
  const r = ramFactice();
  const base = 0x02300000;
  const off = base - 0x02000000;
  r.dv.setUint32(Rom.EQUIPE.pointeur - 0x02000000, base, true);
  r.base = base;
  r.u32(0x08, 1); // libre
  for (let b = 0; b < Rom.PC.boites; b++) for (let c = 0; c < Rom.PC.cases; c++) r.ram.set(CASE_VIDE, off + Rom.PC.debut + b * Rom.PC.tailleBoite + c * Rom.PC.pk);
  const mets = (pks, extras = null) => {
    r.dv.setUint32(off + Rom.EQUIPE.nombre, pks.length, true);
    r.ram.fill(0, off + Rom.EQUIPE.premier, off + Rom.EQUIPE.premier + 6 * 236);
    pks.forEach((pk, i) => r.ram.set(pk, off + Rom.EQUIPE.premier + i * 236));
    r.ram.fill(0, off + Rom.EQUIPE.aprijus, off + Rom.EQUIPE.aprijus + 30);
    pks.forEach((_, i) => r.ram.set(extras?.[i] || [i + 1, i + 1, i + 1, i + 1, i + 1], off + Rom.EQUIPE.aprijus + 5 * i));
  };
  mets(equipe);
  const j = { image: 0, ecritures: [], abimes: 0, enFenetre: () => fenetre && (toujours || j.image % 2 === 1), pasDePause: false };
  const lisBrut = r.emu.read;
  r.emu.read = (a, n) => {
    const b = lisBrut(a, n);
    // (le Pokémon n°1 de l'équipe vu à moitié chiffré : on le montre abîmé dans la fenêtre)
    const debut = base + Rom.EQUIPE.premier + 236 * indexFenetre;
    if (j.enFenetre() && a < debut + 236 && a + n > debut) for (let i = Math.max(a, debut + z0); i < Math.min(a + n, debut + z1); i++) b[i - a] ^= 0x5a;
    return b;
  };
  r.emu.writeChecked = async (a, bytes) => {
    j.ecritures.push({ a, n: bytes.length, enFenetre: j.enFenetre() });
    r.ram.set(bytes, a - 0x02000000);
    const debut = base + Rom.EQUIPE.premier + 236 * indexFenetre;
    if (j.enFenetre() && a < debut + 236 && a + bytes.length > debut) { for (let i = z0 + 20; i < z1 + 20; i++) r.ram[debut - 0x02000000 + i] ^= 0x5a; j.abimes++; } // (la boucle du jeu rechiffre ce qu'on vient d'écrire)
    return true;
  };
  r.emu.fresh = async () => true;
  if (sure) {
    r.emu.step = async (n) => { j.image += n; j.enPause = true; return j.image; };
    r.emu.resume = () => { j.enPause = false; };
    r.emu.paused = () => !!j.enPause;
  }
  if (rom) {
    // La ROM v3 : elle annonce sa capacité et exécute la commande du PC (zone 0x380) entre deux images, avec les fonctions du jeu.
    r.u32(0x354, 1);
    r.u32(0x28, 1); // (VAR_ENSEMBLE : le mode est choisi dans cette partie)
    const ecrireOrig = r.emu.writeChecked;
    const nombre = () => r.dv.getUint32(off + Rom.EQUIPE.nombre, true);
    const slot = (b, c) => off + Rom.PC.debut + b * Rom.PC.tailleBoite + c * Rom.PC.pk;
    const vide = (b, c) => r.ram.slice(slot(b, c), slot(b, c) + 136).every((v, i) => v === CASE_VIDE[i]);
    r.copiesROM = new Map(); // (la ROM recalcule niveau et statistiques d'un Pokémon qui sort du PC : ici, depuis ce qu'elle a rangé)
    r.emu.writeChecked = async (a, bytes) => {
      const ok = await ecrireOrig(a, bytes);
      if (a === Rom.ZONE + 0x380 && r.u32(0x380) !== r.u32(0x384)) {
        const [op, boite, cs, masque] = r.ram.slice(r.z(0x388), r.z(0x388) + 4);
        let n = 0, raison = 0;
        const N = nombre();
        const eq = (i) => off + Rom.EQUIPE.premier + i * 236;
        const retire = (i) => { // Party_RemoveMon : décale les Pokémon ET les modificateurs d'Aprijus
          for (let k = i; k < N - 1; k++) { r.ram.copyWithin(eq(k), eq(k + 1), eq(k + 1) + 236); r.ram.copyWithin(off + Rom.EQUIPE.aprijus + 5 * k, off + Rom.EQUIPE.aprijus + 5 * (k + 1), off + Rom.EQUIPE.aprijus + 5 * (k + 2)); }
          r.ram.fill(0, eq(N - 1), eq(N - 1) + 236); r.ram.fill(0, off + Rom.EQUIPE.aprijus + 5 * (N - 1), off + Rom.EQUIPE.aprijus + 5 * N);
          r.dv.setUint32(off + Rom.EQUIPE.nombre, N - 1, true);
        };
        if (r.u32(0x28) !== 1) raison = 5;
        else if (r.u32(0x08) !== 1) raison = 1;
        else if (op === 1) {
          let m = masque & ((1 << N) - 1);
          if (m === (1 << N) - 1) m &= m - 1;
          const nb = [...Array(6).keys()].filter((i) => m & (1 << i)).length;
          const libres = [];
          for (let b = boite; b >= 0; b--) for (let c = 0; c < 30; c++) if (vide(b, c)) libres.push([b, c]);
          if (!nb) raison = 3; else if (libres.length < nb) raison = 2;
          else for (let i = 5; i >= 0; i--) if (m & (1 << i)) {
            const [b, c] = libres.shift();
            r.copiesROM.set(PK.clePk(r.ram.slice(eq(i), eq(i) + 236)), r.ram.slice(eq(i), eq(i) + 236));
            r.ram.set(r.ram.slice(eq(i), eq(i) + 136), slot(b, c));
            r.dv.setUint32(off + Rom.PC.debut + Rom.PC.drapeaux, (r.dv.getUint32(off + Rom.PC.debut + Rom.PC.drapeaux, true) | (1 << b)) >>> 0, true);
            retire(i); n++;
          }
        } else if (op === 2) {
          const brut = r.ram.slice(slot(boite, cs), slot(boite, cs) + 136);
          if (N >= 6 || vide(boite, cs)) raison = 4;
          else {
            const complet = r.copiesROM.get(PK.clePk(Uint8Array.from([...brut, ...new Uint8Array(100)]).fill(0, 0, 0))) || null;
            const orig = [...r.copiesROM.values()].find((x) => x.slice(0, 136).every((v, i) => (i === 4 || i === 5 ? true : v === brut[i])));
            r.ram.set(PK.appliquerEtatPk(orig || complet, { pv: 9999, statut: 0 }), eq(N));
            r.ram.fill(0, off + Rom.EQUIPE.aprijus + 5 * N, off + Rom.EQUIPE.aprijus + 5 * N + 5);
            r.dv.setUint32(off + Rom.EQUIPE.nombre, N + 1, true);
            r.ram.set(CASE_VIDE, slot(boite, cs));
            r.dv.setUint32(off + Rom.PC.debut + Rom.PC.drapeaux, (r.dv.getUint32(off + Rom.PC.debut + Rom.PC.drapeaux, true) | (1 << boite)) >>> 0, true);
            n = 1;
          }
        } else if (op === 3) {
          for (let i = 0; i < N; i++) if (masque & (1 << i)) { r.ram.set(PK.appliquerEtatPk(r.ram.slice(eq(i), eq(i) + 236), { pv: 9999, statut: 0 }), eq(i)); n++; }
          if (!n) raison = 3;
        } else raison = 3;
        r.ram[r.z(0x38c)] = raison ? 2 : 1; r.ram[r.z(0x38d)] = n; r.ram[r.z(0x38e)] = raison;
        r.u32(0x384, r.u32(0x380));
      }
      return ok;
    };
  }
  Object.assign(r, { mets, jeu: j, off, equipeEnRam: () => { const n = r.dv.getUint32(off + Rom.EQUIPE.nombre, true); return Array.from({ length: n }, (_, i) => r.ram.slice(off + Rom.EQUIPE.premier + i * 236, off + Rom.EQUIPE.premier + (i + 1) * 236)); },
    aprijus: (i) => [...r.ram.slice(off + Rom.EQUIPE.aprijus + 5 * i, off + Rom.EQUIPE.aprijus + 5 * i + 5)],
    caseEnRam: (b, c) => r.ram.slice(off + Rom.PC.debut + b * Rom.PC.tailleBoite + c * Rom.PC.pk, off + Rom.PC.debut + b * Rom.PC.tailleBoite + (c + 1) * Rom.PC.pk),
    drapeaux: () => r.dv.getUint32(off + Rom.PC.debut + Rom.PC.drapeaux, true), photo: () => r.ram.slice(),
    pose: (b, c, pk) => r.ram.set(pk.slice(0, 136), off + Rom.PC.debut + b * Rom.PC.tailleBoite + c * Rom.PC.pk) });
  return r;
}
const MONS = [1, 2, 3, 4, 5, 6].map((i) => mkPk({ pid: 0x40000000 + i * 0x1111, tid: 100 + i, sid: 7, espece: 10 + i, niveau: 5 + i, pv: 20 + i, pvMax: 30 + i }));
const CLES = MONS.map((m) => PK.clePk(m));

test('cimetière (mémoire réelle) : range dans la boîte 18, garde l’ordre, les Aprijus suivent, le drapeau de boîte est levé', async () => {
  const r = ramPc({ equipe: MONS.slice(0, 4) });
  const m = Rom.creerMemoireRom(r.emu);
  assert.equal(m.ecritureSure(), true);
  const res = await m.rangerAuPc([CLES[1], CLES[3]]);
  assert.equal(res.ok, true);
  assert.deepEqual(res.ranges.map((x) => [x.cle, x.boite, x.case, x.espece]), [[CLES[1], 17, 0, 12], [CLES[3], 17, 1, 14]]);
  assert.deepEqual(res.ranges[0].pk, MONS[1], 'la copie d’origine de 236 octets est rendue (le PC n’en garde que 136)');
  assert.deepEqual(r.equipeEnRam().map((p) => PK.clePk(p)), [CLES[0], CLES[2]], 'l’équipe garde son ordre');
  assert.deepEqual(r.aprijus(0), [1, 1, 1, 1, 1]);
  assert.deepEqual(r.aprijus(1), [3, 3, 3, 3, 3], 'les modificateurs d’Aprijus suivent leur Pokémon');
  assert.deepEqual(r.aprijus(2), [0, 0, 0, 0, 0], 'et les places libérées sont remises à zéro');
  assert.deepEqual([...r.caseEnRam(17, 0)], [...MONS[1].slice(0, 136)].map((v, i) => (i === 4 || i === 5 ? 0 : v)), 'la structure de boîte = les 136 premiers octets');
  assert.equal(r.drapeaux(), 1 << 17, 'le jeu n’écrit que les boîtes marquées modifiées en sauvegardant');
  assert.equal(m.trouverAuPc(CLES[1]).boite, 17);
  assert.equal(m.trouverAuPc(CLES[0]), null);
  // le suivant va à la case suivante, puis aux boîtes d'avant quand la 18e est pleine
  for (let c = 2; c < 30; c++) r.pose(17, c, MONS[5]);
  const encore = await m.rangerAuPc([CLES[0]]);
  assert.deepEqual([encore.ok, encore.ranges?.[0].boite, encore.ranges?.[0].case], [true, 16, 0], 'boîte pleine : la boîte libre précédente, comme moveToGraveyard');
  assert.equal(r.drapeaux(), (1 << 17) | (1 << 16));
});

test('cimetière : jamais le dernier Pokémon de l’équipe ; hors état libre, boîtes pleines : rien n’est modifié', async () => {
  const r = ramPc({ equipe: MONS.slice(0, 3) });
  const m = Rom.creerMemoireRom(r.emu);
  const avant = r.photo();
  // toute l'équipe est « morte » : le premier reste
  const res = await m.rangerAuPc(CLES.slice(0, 3));
  assert.equal(res.ok, true);
  assert.deepEqual(res.gardes, [CLES[0]]);
  assert.deepEqual(r.equipeEnRam().map((p) => PK.clePk(p)), [CLES[0]]);
  // un seul Pokémon, mort : il reste
  const seul = await m.rangerAuPc([CLES[0]]);
  assert.deepEqual([seul.ok, seul.erreur, seul.gardes], [false, 'dernier', [CLES[0]]]);
  assert.equal(r.equipeEnRam().length, 1);
  // pas libre sur la carte : combat, menu, script, hors carte
  for (const etat of [0, 2, 3, 4, 5]) {
    r.u32(0x08, etat);
    const p = r.photo();
    const x = await m.rangerAuPc([CLES[0]]);
    assert.equal(x.erreur, 'unsafe', `état ${etat}`);
    assert.deepEqual(r.photo(), p, 'rien d’écrit');
  }
  r.u32(0x08, 1);
  // boîtes 1 à 18 pleines : un message, rien n'est modifié
  const r2 = ramPc({ equipe: MONS.slice(0, 3) });
  for (let b = 0; b <= 17; b++) for (let c = 0; c < 30; c++) r2.pose(b, c, MONS[5]);
  const m2 = Rom.creerMemoireRom(r2.emu);
  const p2 = r2.photo();
  const pleine = await m2.rangerAuPc([CLES[1]]);
  assert.deepEqual([pleine.ok, pleine.erreur], [false, 'pleine']);
  assert.deepEqual(r2.photo(), p2);
  // une clé qui n'est pas dans l'équipe
  assert.equal((await m2.rangerAuPc(['00000000-0-0'])).erreur, 'absent');
  assert.ok(avant);
});

test('cimetière : une écriture qui ne prend pas est annulée, le jeu n’est jamais laissé à moitié rangé', async () => {
  for (const cible of ['equipe', 'pc']) {
    const r = ramPc({ equipe: MONS.slice(0, 4) });
    const m = Rom.creerMemoireRom(r.emu);
    const avant = r.photo();
    const ecrire = r.emu.writeChecked;
    // (le jeu « perd » l'écriture : ok rendu, RAM inchangée – un jeu qui déplace sa sauvegarde)
    r.emu.writeChecked = async (a, b) => {
      const dansEquipe = a >= r.base + Rom.EQUIPE.nombre && a < r.base + Rom.EQUIPE.aprijus + 30;
      const dansPc = a >= r.base + Rom.PC.debut && a < r.base + Rom.PC.debut + Rom.PC.drapeaux + 4;
      if ((cible === 'equipe' && dansEquipe) || (cible === 'pc' && dansPc && b.length === 136)) return true;
      return ecrire(a, b);
    };
    const res = await m.rangerAuPc([CLES[1]]);
    assert.deepEqual([res.ok, res.erreur], [false, 'ecriture'], cible);
    r.emu.writeChecked = ecrire;
    assert.deepEqual(r.photo(), avant, `${cible} : tout est remis comme avant (jamais le Pokémon dans l’équipe ET au PC)`);
  }
});

test('cimetière : l’équipe est relue par le jeu à chaque image – on n’écrit que sur une image où elle se lit juste, jeu arrêté', async () => {
  // sans le pas à pas (l'ancienne manière) : écrire dans la fenêtre abîme un Pokémon
  const naif = ramPc({ fenetre: true, equipe: MONS.slice(0, 4) });
  naif.emu.step = undefined;
  const mn = Rom.creerMemoireRom(naif.emu);
  assert.equal(mn.ecritureSure(), false);
  assert.equal((await mn.rangerAuPc([CLES[1]])).erreur, 'pasdepause', 'sans pas à pas, le PC n’est jamais touché');
  assert.equal((await mn.sortirDuPc(CLES[1], { copie: MONS[1] })).erreur, 'pasdepause');
  for (const [depart, queue] of [[0, false], [1, false], [0, true], [1, true]]) { // (la fin de la structure, sans somme de contrôle, est abîmée par le jeu aussi)
    const r = ramPc({ fenetre: true, queue, equipe: MONS.slice(0, 5) });
    r.jeu.image = depart; // une fois en fenêtre, une fois hors fenêtre au départ
    const m = Rom.creerMemoireRom(r.emu);
    const res = await m.rangerAuPc([CLES[0], CLES[2]]);
    assert.equal(res.ok, true, `départ ${depart}`);
    assert.equal(r.jeu.abimes, 0, 'aucune écriture dans la fenêtre : aucun Pokémon abîmé');
    assert.ok(r.jeu.ecritures.every((e) => !e.enFenetre), 'toutes les écritures sont sur une image où l’équipe se lit juste');
    assert.equal(r.jeu.enPause, false, 'le jeu est relancé à la fin');
    assert.ok(r.equipeEnRam().every((p) => PK.pkValide(p)));
    r.jeu.image = 0; // (hors fenêtre pour relire)
    assert.ok(r.equipeEnRam().every((p) => PK.pkStable(p)), 'ni le début ni la fin de chaque Pokémon n’est abîmé');
    assert.deepEqual(r.equipeEnRam().map((p) => PK.clePk(p)), [CLES[1], CLES[3], CLES[4]]);
    // le jeu que le joueur avait arrêté lui-même reste arrêté
    const r2 = ramPc({ fenetre: true, queue, equipe: MONS.slice(0, 3) });
    r2.jeu.enPause = true;
    const m2 = Rom.creerMemoireRom(r2.emu);
    assert.equal((await m2.rangerAuPc([CLES[1]])).ok, true);
    assert.equal(r2.jeu.enPause, true, 'resté en pause : c’est le joueur qui l’avait voulu');
  }
  // l'ancien chemin (réserver / restituer) passe aussi par là
  const r3 = ramPc({ fenetre: true, equipe: MONS.slice(0, 4) });
  const m3 = Rom.creerMemoireRom(r3.emu);
  const res3 = await m3.reserverPokemon(1);
  assert.equal(res3.ok, true);
  assert.equal(r3.jeu.abimes, 0);
});

test('cimetière : le retour du PC dans l’équipe (Pacte) – copie d’origine, soigné, case vidée, équipe pleine, pas de copie', async () => {
  const mort = mkPk({ pid: 0x50505050, tid: 9, sid: 9, espece: 25, niveau: 14, pv: 0, pvMax: 44, statut: 3 });
  const cle = PK.clePk(mort);
  const r = ramPc({ equipe: [MONS[0], mort, MONS[2]] });
  const m = Rom.creerMemoireRom(r.emu);
  const rg = await m.rangerAuPc([cle]);
  assert.equal(rg.ok, true);
  assert.equal(r.equipeEnRam().length, 2);
  // pas de copie d'origine : il reste au PC
  assert.deepEqual(await m.sortirDuPc(cle, {}), { ok: false, erreur: 'sansCopie' });
  assert.deepEqual(await m.ranimer(cle, {}), { ok: true, auPc: true, boite: 17, espece: 25 });
  // une copie d'un AUTRE Pokémon : refusée
  assert.equal((await m.sortirDuPc(cle, { copie: MONS[4] })).erreur, 'sansCopie');
  const dedans = await m.ranimer(cle, { copie: rg.ranges[0].pk });
  assert.deepEqual(dedans, { ok: true, revenu: true, dePc: true, boite: 17, espece: 25 });
  const eq = r.equipeEnRam();
  assert.deepEqual(eq.map((p) => PK.clePk(p)), [PK.clePk(MONS[0]), PK.clePk(MONS[2]), cle], 'à la fin de l’équipe');
  const l = PK.lirePk(eq[2]);
  assert.deepEqual([l.pv, l.pvMax, l.statut, l.niveau, l.espece], [44, 44, 0, 14, 25], 'soigné, son niveau et ses PV max de la copie');
  assert.equal(m.trouverAuPc(cle), null, 'plus au PC');
  assert.deepEqual([...r.caseEnRam(17, 0)], [...CASE_VIDE], 'la case est vidée comme le jeu la vide');
  assert.deepEqual(r.aprijus(2), [0, 0, 0, 0, 0]);
  // équipe pleine : il reste au PC
  const r2 = ramPc({ equipe: [MONS[0], mort, ...MONS.slice(2, 6)] });
  const m2 = Rom.creerMemoireRom(r2.emu);
  const rg2 = await m2.rangerAuPc([cle]);
  r2.mets([...r2.equipeEnRam(), MONS[1]], null);
  assert.equal(r2.equipeEnRam().length, 6);
  assert.equal((await m2.sortirDuPc(cle, { copie: rg2.ranges[0].pk })).erreur, 'pleine');
  assert.deepEqual(await m2.ranimer(cle, { copie: rg2.ranges[0].pk }), { ok: true, auPc: true, boite: 17, espece: 25 });
  assert.notEqual(m2.trouverAuPc(cle), null, 'toujours au PC');
});

test('cimetière : on n’attend que les Pokémon qu’on touche – le premier, relu à chaque image, ne gêne pas quand on range le troisième', async () => {
  // le Pokémon n°0 est « à moitié chiffré » à CHAQUE image (le cas de l'hôte natif : environ neuf images sur dix)
  const r = ramPc({ fenetre: true, toujours: true, indexFenetre: 0, equipe: MONS.slice(0, 4) });
  const m = Rom.creerMemoireRom(r.emu);
  assert.deepEqual(m.lireEquipe(), [], 'rien ne se lit en entier');
  // mais la clé du Pokémon n°0 est connue d'une lecture juste d'avant : on sait qu'il n'est pas de ceux qu'on range
  r.jeu.image = 0;
  const avant = r.photo();
  const premier = m._equipeSouple(); // (une lecture « souple » : chaque Pokémon avec sa validité ; mémorise les clés des Pokémon lus juste)
  assert.deepEqual(premier.valides, [false, true, true, true]);
  assert.deepEqual(premier.cles, [null, CLES[1], CLES[2], CLES[3]]);
  const res = await m.rangerAuPc([CLES[2]]);
  assert.equal(res.erreur, 'illisible', 'le Pokémon n°0 est de clé inconnue : il pourrait être celui qu’on range, on ne devine pas');
  assert.deepEqual(r.photo(), avant);
  // une lecture juste d'avant (hors fenêtre) donne sa clé : la suite ne dépend plus de lui
  r.jeu.image = 0; r.jeu.enFenetre = () => false;
  assert.equal(m._equipeBrute().cles[0], CLES[0]);
  r.jeu.enFenetre = () => true;
  const res2 = await m.rangerAuPc([CLES[2]]);
  assert.equal(res2.ok, true, 'le Pokémon n°0 reste à moitié chiffré à chaque image : on ne l’attend pas, on n’y touche pas');
  assert.equal(r.jeu.abimes, 0);
  assert.deepEqual(r.equipeEnRam().map((p) => PK.clePk(p)).filter((_, i) => i > 0), [CLES[1], CLES[3]]);
  assert.deepEqual(r.jeu.ecritures.filter((e) => e.a >= r.base + Rom.EQUIPE.premier && e.a < r.base + Rom.EQUIPE.premier + 236).length, 0, 'aucune écriture dans le premier Pokémon');
  // ranger le premier, lui, demande toute l'équipe lisible : jamais à une image où il est à moitié chiffré
  const res3 = await m.rangerAuPc([CLES[0]]);
  assert.equal(res3.erreur, 'illisible');
  assert.equal(r.jeu.abimes, 0);
});

test('cimetière (ROM v3) : la ROM exécute la commande du PC entre deux images – rangement, reprise, soin, refus – sans écrire dans l’équipe', async () => {
  const mort = mkPk({ pid: 0x50505050, tid: 9, sid: 9, espece: 25, niveau: 14, pv: 0, pvMax: 44, statut: 3 });
  const cle = PK.clePk(mort);
  const r = ramPc({ rom: true, sure: false, fenetre: true, toujours: true, indexFenetre: 1, equipe: [MONS[0], mort, MONS[2], MONS[3]] });
  const m = Rom.creerMemoireRom(r.emu);
  assert.equal(m.pcRom(), true);
  assert.equal(m.peutAvancer(), false, 'pas de pas à pas : la ROM suffit');
  assert.equal(m.ecritureSure(), true);
  r.jeu.image = 0;
  // la clé du Pokémon n°1 (à moitié chiffré à chaque image) vient d'une lecture juste d'avant
  r.jeu.enFenetre = () => false;
  assert.equal(m._equipeBrute().cles[1], cle);
  r.jeu.enFenetre = () => true;
  const res = await m.rangerAuPc([cle]);
  assert.equal(res.ok, true);
  assert.deepEqual(res.ranges.map((x) => [x.cle, x.boite, x.case, x.espece]), [[cle, 17, 0, 25]]);
  assert.equal(r.jeu.ecritures.filter((e) => e.a >= r.base + Rom.EQUIPE.premier && e.a < r.base + Rom.EQUIPE.aprijus + 30).length, 0, 'l’hôte n’écrit rien dans l’équipe : la ROM fait tout');
  assert.equal(r.equipeEnRam().length, 3);
  assert.equal(r.drapeaux(), 1 << 17);
  assert.deepEqual(r.aprijus(1), [3, 3, 3, 3, 3], 'les Aprijus ont suivi (Party_RemoveMon)');
  assert.deepEqual(r.aprijus(2), [4, 4, 4, 4, 4]);
  // la reprise : sans copie d'origine, la ROM refait les statistiques
  r.jeu.enFenetre = () => false;
  const back = await m.ranimer(cle);
  assert.deepEqual(back, { ok: true, revenu: true, dePc: true, boite: 17, espece: 25 });
  assert.equal(r.equipeEnRam().length, 4);
  assert.equal(PK.lirePk(r.equipeEnRam()[3]).pv > 0, true, 'soigné');
  assert.equal(m.trouverAuPc(cle), null);
  // soigner un Pokémon de l'équipe
  r.mets([MONS[0], mkPk({ pid: 0x77, espece: 7, pv: 0, pvMax: 30, statut: 5 })]);
  const k7 = PK.clePk(r.equipeEnRam()[1]);
  assert.deepEqual(await m.ranimer(k7), { ok: true, revenu: true });
  assert.equal(PK.lirePk(r.equipeEnRam()[1]).pv > 0, true);
  // les refus de la ROM : pas libre, mode inactif, dernier, boîtes pleines, équipe pleine
  r.u32(0x08, 4);
  assert.equal((await m.rangerAuPc([k7])).erreur, 'unsafe');
  r.u32(0x08, 1);
  r.u32(0x28, 0);
  assert.equal((await m.rangerAuPc([k7])).erreur, 'inactif');
  r.u32(0x28, 1);
  assert.deepEqual([(await m.rangerAuPc([PK.clePk(r.equipeEnRam()[0])]))].map((x) => [x.ok, x.erreur]), [[true, undefined]], 'deux Pokémon : on peut en ranger un');
  assert.equal((await m.rangerAuPc([k7])).erreur, 'dernier', 'le dernier reste');
  const pleine = ramPc({ rom: true, equipe: MONS.slice(0, 3) });
  for (let b = 0; b <= 17; b++) for (let c = 0; c < 30; c++) pleine.pose(b, c, MONS[5]);
  const mp = Rom.creerMemoireRom(pleine.emu);
  const avantP = pleine.photo();
  assert.equal((await mp.rangerAuPc([CLES[1]])).erreur, 'pleine');
  assert.equal(pleine.equipeEnRam().length, 3);
  assert.ok(avantP);
  // la commande précédente sans réponse : on ne les empile pas
  const bloque = ramPc({ rom: true, equipe: MONS.slice(0, 3) });
  bloque.u32(0x380, 5); bloque.u32(0x384, 4);
  assert.equal((await Rom.creerMemoireRom(bloque.emu).rangerAuPc([CLES[1]])).erreur, 'occupe');
});

// ---- le cimetière dans le concentrateur --------------------------------------------------------------------------------

/** Trois joueurs ; p1 a une équipe de quatre Pokémon dont les liens sont donnés par `morts` (indices de l'équipe de p1 à tuer). */
function mondeCimetiere({ morts = [], auto = false, equipe = MONS.slice(0, 4) } = {}) {
  const x = tripleHub();
  const enc = (key, species) => ({ species, nickname: '', level: 10, outcome: 'caught', key });
  equipe.forEach((pk, i) => {
    x.doc.set(`enc:m5-${i}:p1`, enc(PK.clePk(pk), 10 + i));
    x.doc.set(`enc:m5-${i}:p2`, enc(`0000000${i}-1-2`, 16));
    x.doc.set(`enc:m5-${i}:p3`, enc(`0000000${i}-1-3`, 19));
  });
  x.mems.p1.equipe = equipe.map(membre);
  for (const i of morts) R.markDead(x.doc, MANIFEST, `m5-${i}`, { slot: 'p2', cause: 'test' });
  if (auto) x.hubs.p1.setCimetiereAuto(true);
  return x;
}

test('hub (cimetière) : par défaut on demande (un clic) ; rien n’est déplacé avant', async () => {
  const x = mondeCimetiere({ morts: [1, 3] });
  const h = x.hubs.p1;
  await x.tick();
  await x.tick();
  const c = h.cimetiere();
  assert.deepEqual(c.morts.map((m) => m.cle), [PK.clePk(MONS[1]), PK.clePk(MONS[3])], 'les liens morts, dans l’ordre de l’équipe');
  assert.equal(c.auto, false);
  assert.equal(x.mems.p1.rangements.length, 0, 'sans clic, rien n’est rangé');
  assert.equal(x.mems.p2.rangements.length + x.mems.p3.rangements.length, 0, 'et chez les autres non plus : seulement MES Pokémon');
  h.plusTard();
  assert.equal(h.cimetiere().reporte, true);
  await x.tick();
  assert.equal(x.mems.p1.rangements.length, 0);
  // le clic
  await h.ranger();
  assert.deepEqual(x.mems.p1.rangements, [[PK.clePk(MONS[1]), PK.clePk(MONS[3])]]);
  assert.deepEqual(x.mems.p1.equipe.map((m) => m.cle), [PK.clePk(MONS[0]), PK.clePk(MONS[2])]);
  const d = h.cimetiere();
  assert.equal(d.dernier.boite, 18, 'la boîte 18 (affichée à partir de 1)');
  assert.equal(d.dernier.ranges.length, 2);
  assert.equal(d.morts.length, 0);
  assert.ok(x.doc.get(`ens:pc:${PK.clePk(MONS[1])}`)?.pk, 'la copie d’origine est gardée dans la partie : le Pacte en a besoin');
  assert.equal((await h.ranger()), null, 'plus rien à ranger');
});

test('hub (cimetière) : en automatique, rangé au premier moment sûr – jamais en combat, menu ou script, ni pendant un pacte', async () => {
  const x = mondeCimetiere({ morts: [2], auto: true });
  const h = x.hubs.p1;
  for (const etat of [4, 5]) { x.mems.p1.combat = etat === 5 ? 2 : 1; await x.tick(); assert.equal(x.mems.p1.rangements.length, 0, `en combat ${etat}`); }
  x.mems.p1.combat = 0;
  x.mems.p1.sur = false; // menu, script
  await x.tick();
  assert.equal(x.mems.p1.rangements.length, 0, 'ni dans un menu ni dans un script');
  x.mems.p1.sur = true;
  await x.tick();
  assert.deepEqual(x.mems.p1.rangements, [[PK.clePk(MONS[2])]]);
  assert.equal(h.cimetiere().morts.length, 0);
  assert.equal(x.doc.get('ens:auto:p1'), true, 'le réglage est gardé par joueur, dans la partie');
  assert.equal(x.hubs.p2.cimetiereAuto(), false, 'et ne vaut pas pour les autres joueurs');
  // un autre meurt pendant un pacte en cours : on attend la fin
  R.markDead(x.doc, MANIFEST, 'm5-0', { slot: 'p3', cause: 'test' });
  h.pacte.courant = { id: 'x', phase: 'vote', end: null, votes: {}, readys: {} };
  await x.tick();
  assert.equal(x.mems.p1.rangements.length, 1, 'pas pendant un pacte');
  h.pacte.courant = null;
  await x.tick(ENS.cimetiere.retardMs + 100); // (le délai entre deux essais)
  assert.equal(x.mems.p1.rangements.length, 2);
  // le mode désactivé : rien
  const y = mondeCimetiere({ morts: [1], auto: true });
  y.hubs.p1.setActif(false);
  await y.tick();
  assert.equal(y.mems.p1.rangements.length, 0);
});

test('hub (cimetière) : le dernier Pokémon reste ; boîtes pleines = un message sans insister ; une écriture ratée est réessayée', async () => {
  // toute l'équipe est morte
  const x = mondeCimetiere({ morts: [0, 1, 2, 3], auto: true });
  await x.tick();
  assert.deepEqual(x.mems.p1.equipe.map((m) => m.cle), [PK.clePk(MONS[0])]);
  assert.deepEqual(x.hubs.p1.cimetiere().dernier.gardes, [PK.clePk(MONS[0])]);
  const n = x.mems.p1.rangements.length;
  for (let i = 0; i < 6; i++) await x.tick(1500);
  assert.equal(x.mems.p1.rangements.length, n, 'le dernier Pokémon mort : on n’insiste pas');
  assert.equal(x.hubs.p1.cimetiere().erreur, 'dernier');
  // boîtes pleines
  const y = mondeCimetiere({ morts: [1], auto: true });
  y.mems.p1.pcLibres = 0;
  await y.tick();
  assert.equal(y.hubs.p1.cimetiere().erreur, 'pleine');
  assert.equal(y.mems.p1.equipe.length, 4, 'rien n’est modifié');
  const essais = y.mems.p1.rangements.length;
  for (let i = 0; i < 6; i++) await y.tick(1500);
  assert.equal(y.mems.p1.rangements.length, essais);
  y.mems.p1.pcLibres = 5; // de la place au PC : le clic réessaie
  await y.hubs.p1.ranger();
  assert.equal(y.mems.p1.rangements.length, 1);
  assert.equal(y.hubs.p1.cimetiere().erreur, null);
  // une écriture qui échoue : réessayée plus tard
  const z = mondeCimetiere({ morts: [1], auto: true });
  z.mems.p1.echecs.add('ranger');
  await z.tick();
  assert.equal(z.hubs.p1.cimetiere().erreur, 'ecriture');
  z.mems.p1.echecs.delete('ranger');
  await z.tick(5000);
  assert.equal(z.mems.p1.rangements.length, 1, 'réessayé après le délai');
  // un lecteur sans pas à pas : un message, jamais d'écriture
  const w = mondeCimetiere({ morts: [1], auto: true });
  w.mems.p1.sure = false;
  await w.tick();
  assert.equal(w.hubs.p1.cimetiere().erreur, 'pasdepause');
  assert.equal(w.mems.p1.equipe.length, 4);
});

test('hub (cimetière) : le Pacte ramène le Pokémon du PC directement dans l’équipe – sinon il y reste – et il n’y est pas remis', async () => {
  const x = mondeCimetiere({ morts: [1], auto: true });
  const h = x.hubs.p1;
  await x.tick();
  const cle = PK.clePk(MONS[1]);
  assert.equal(x.mems.p1.pc.length, 1);
  // le Pacte du hub : chaque joueur relève son Pokémon (ici p1 : celui du PC)
  const r = await h.pacte.mem.ranimer(cle);
  assert.deepEqual([r.ok, r.revenu, r.dePc], [true, true, true]);
  assert.equal(x.mems.p1.pc.length, 0, 'sorti du PC');
  assert.deepEqual(x.mems.p1.revenus, [cle]);
  assert.equal(x.mems.p1.equipe.at(-1).cle, cle, 'dans l’équipe');
  assert.equal(x.doc.get(`ens:pc:${cle}`), undefined, 'sa copie n’a plus d’objet');
  assert.equal(h.cimetiere().retour.revenu, true);
  // le lien est encore mort un moment (le document se met à jour) : le cimetière ne le remet pas au PC
  await x.tick(); await x.tick();
  assert.equal(x.mems.p1.pc.length, 0, 'protégé : pas remis au PC');
  assert.equal(x.mems.p1.rangements.length, 1);
  // plus tard, un pacte raté (le lien reste mort) : après la protection, il retourne au PC
  await x.tick(ENS.cimetiere.protegeMs + 1000);
  await x.tick();
  assert.equal(x.mems.p1.rangements.length, 2);
  assert.equal(x.mems.p1.pc.length, 1);
  // équipe pleine : il reste au PC (et le pacte n'échoue pas pour autant)
  const y = mondeCimetiere({ morts: [1], auto: true, equipe: MONS.slice(0, 5) });
  await y.tick();
  y.mems.p1.equipe.push(membre(MONS[5]), membre(MKPK(77)));
  y.mems.p1.equipe.length = 6;
  const r2 = await y.hubs.p1.pacte.mem.ranimer(PK.clePk(MONS[1]));
  assert.deepEqual([r2.ok, r2.auPc, r2.boite], [true, true, 17]);
  assert.equal(y.hubs.p1.cimetiere().retour.revenu, false);
  assert.equal(y.mems.p1.pc.length, 1);
});
const MKPK = (i) => mkPk({ pid: 0x60000000 + i, tid: 1, sid: 1, espece: 20 });
