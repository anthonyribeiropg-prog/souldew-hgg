# SoulDew pour HeartGold Generations (souldew-hgg)

Version **non officielle** de [SoulDew](https://github.com/souldewapp/souldew) 3.3.0, qui sait lire
**Pokémon HeartGold Generations** (et toute ROM HeartGold/SoulSilver construite sur hg-engine). Elle n'est ni faite
ni soutenue par l'équipe de SoulDew : pour un problème avec cette version, ouvrez une issue ici, pas chez eux.
Comme SoulDew, elle est sous licence GPL-3.0 ou ultérieure (`LICENSE`). Aucune ROM n'est fournie.

Installateur : `souldew-3.3.0-hgg-win-x64-setup.exe`, dans les Releases de ce dépôt.

## Ce qui change par rapport à SoulDew 3.3.0

- **Reconnaissance par le contenu de la ROM**, jamais par le CRC ni le nom du fichier : une ROM avec l'en-tête de
  HeartGold/SoulSilver (IPKE, IPKF, IPGE…) dont les données d'espèces (`a/0/0/2`) ont bien plus que les 508 entrées
  d'origine est une ROM hg-engine. Une nouvelle version, une copie randomisée ou la traduction française de HGG sont
  donc reconnues sans rien changer. Dans la bibliothèque, la ROM apparaît comme le hack « Pokémon HeartGold
  Generations » (jeu de base : HeartGold), aussi dans un .zip.
- **Espèces** : les numéros d'hg-engine sont convertis vers le Pokédex national (1–493 identiques, 494/495 Œuf,
  544–1075 = national + 50, de Victini à Pêchaminus), contrôlés par les noms de la ROM (banque 237 de `a/0/2/7`), dans
  n'importe quelle langue connue de SoulDew — la traduction française fonctionne. Les noms raccourcis à 10 lettres
  (« Blacefalon », « Iron Neck »…) gardent leur Pokémon. Les formes (Méga, Alola, Galar, Hisui, Paldea : numéros
  1076–1392) sont reliées à leur espèce et à leur numéro de forme officiel.
- **Équipe et combats en direct** (émulateur intégré) : espèce et forme de la structure Pokémon (bloc A, octet de
  forme), attaques (numérotation hg-engine → officielle : Aiguisage est la 471 d'hg-engine, la 468 officielle),
  **talents sur 9 bits** (le bit de poids fort est rangé par hg-engine dans le haut du champ d'expérience), objets tenus
  avec les noms de la ROM (800 objets), adversaires des combats (structures de combat d'hg-engine).
- **Types** lus dans la ROM : type Fée (type 9 d'hg-engine), types des 1 025 Pokémon et de leurs formes, table des
  types de la ROM.
- **Coupé pour ce hack** (ils écriraient les numéros de HeartGold d'origine dans la partie) : randomizer intégré
  (UPR ZX ne connaît que 493 Pokémon et casserait la ROM — utilisez votre propre randomizer), triches, échanges et
  combats en lien, raids, lecture/modification de la sauvegarde par un émulateur externe (« cimetière » compris). Le
  taux de shiny de SoulDew n'est pas proposé non plus (ROM inconnue → pas de patch).
- Aucun plafond de niveau n'est affiché pour ce hack (SoulDew n'a pas la liste des champions de HGG ; c'est son
  comportement normal pour un hack).

## Installer

L'installateur s'installe **par-dessus SoulDew 3.3.0** (même application, même dossier
`%LOCALAPPDATA%\Programs\souldew`) : lance simplement `souldew-3.3.0-hgg-win-x64-setup.exe`. Tes données (runs,
bibliothèque, réglages dans `%APPDATA%\SoulLink Studio`) sont conservées.

- Windows SmartScreen peut avertir (installateur non signé, comme l'officiel) : « Informations complémentaires » →
  « Exécuter quand même ».
- Installer **à côté** de la version officielle n'est pas possible proprement : les deux versions partagent le même
  dossier de données et le même port (47390). Pour revenir à l'officielle, réinstalle
  `souldew-3.3.0-win-x64-setup.exe` (Releases de SoulDew).
- Pour jouer en Soul Link, **tous les joueurs** doivent avoir cette version (sinon leur SoulDew lit HGG comme un
  HeartGold normal et se trompe d'espèces).

## Mises à jour automatiques : désactivées

La mise à jour automatique de SoulDew remplacerait cette version par l'officielle (qui ne connaît pas HGG). Dans cette
build, la source des mises à jour est vidée dans le `package.json` embarqué (`updates` : ni dépôt, ni flux, ni clé) :
SoulDew ne cherche ni n'installe plus aucune mise à jour. Si une nouvelle version officielle sort, il faudra refaire
cette modification dessus (`node scripts/dist-hgg.mjs` reconstruit l'installateur de cette façon).

## Vérifié

- Toute la suite de tests du projet : 2 433 tests, 0 échec (39 ignorés faute de ROM/outils), dont 13 nouveaux dans
  `test/hgengine.test.mjs`. (Lors d'un premier passage, trois tests sans rapport — rendu Chromium, partage d'écran — ont
  échoué sous la charge ; ils passent seuls et au second passage complet.)
- L'application construite (`dist\win-unpacked`) : `package.json` embarqué sans source de mise à jour, code hg-engine
  présent ; son serveur, lancé à part avec un dossier de données jetable, reconnaît la ROM finale dans la bibliothèque
  comme « HeartGold Generations » (jeu HeartGold). Le test de fumée complet du projet n'a pas pu tourner (port
  47390 occupé par une autre copie de SoulDew). L'installateur lui-même n'a pas été exécuté.
- Avec une ROM `Pokemon HeartGold Generations v2.0.nds` et sa copie randomisée : reconnaissance, tableau des
  espèces exact (1–493 et 544–1075 → national, 0 erreur, 315 formes), Fée, attaques, objets.
- Dans l'émulateur intégré (lecteur rapide, melonDS) avec la vraie ROM v2.0, nouvelle partie jusqu'à la Route 29
  (outil `scripts/rom-matrix.mjs`, plan de touches écrit pour l'occasion) : starter lu en direct (Germignon n° 152,
  Rugissement/Charge), combats sauvages lus (Roucool, Étourmi, Fouinette, Keunotor, Rattata… et **Lapyro n° 659** —
  numéro interne 709 —, avec ses attaques), panneau de lieu « New Bark Town » puis « Route 29 ». Le lieu ne marchait
  pas au départ (hg-engine range la carte ailleurs dans la sauvegarde) : corrigé, il se lit maintenant par le pointeur
  de position du jeu.
- Une ROM HeartGold Generations modifiée (menu de départ, randomizer en jeu, français) est reconnue (hg-engine, mêmes 1 393 entrées,
  tableau des espèces exact, Fée, 803 objets, noms de lieux) — vérifié sur le fichier, pas joué dans l'émulateur (son
  menu de départ change l'intro du plan de touches).

## Pas encore vérifié

- Un Pokémon de 5e génération ou plus **dans l'équipe** (capturé) en jeu réel : vérifié en combat et par les tests,
  pas par une vraie capture (pas de Poké Balls à ce stade du jeu ; elles viennent plus loin dans l'histoire).
- Boîtes PC, badges, K.O. et morts en conditions réelles, Méga-Évolution, formes en combat.
- Le menu de départ et le randomizer en jeu de la ROM finale, et la ROM en français en jeu (les noms français sont
  reconnus dans les tests).

## Pour développer

L'essentiel est dans
`shared/live/hgengine.mjs`, `shared/hackprofiles.mjs` (profil `heartgold-generations`) et les tests dans
`test/hgengine.test.mjs`. Test avec la vraie ROM :
`SOULDEW_TEST_ROMS=<dossier contenant la ROM> node --test test/hgengine.test.mjs` (ne jamais committer de ROM).
