# ATC-sim

Simulateur de contrôle d'approche radar, en français, dans le navigateur. Dix aéroports réels, avec la phraséologie de chaque pays, à lire ou à écouter, et des ordres que l'on peut donner au micro.

| Pays | Aéroports | Données |
|---|---|---|
| France | Nice, Toulouse, Roissy | pistes, points, arrivées, ILS et altitudes minimales publiés par le SIA |
| États-Unis | New York (JFK), Atlanta, Los Angeles, San Francisco, Honolulu | pistes, points, arrivées, ILS et altitudes minimales publiés par la FAA |
| Suisse, Royaume-Uni | Genève, Londres (Heathrow) | pistes, balises et points réels ; **arrivées simplifiées** et altitudes minimales calculées depuis le relief, car leurs publications officielles ne sont pas réutilisables librement |

> Jeu uniquement. Ne pas utiliser pour la navigation réelle.

## Où en est le projet

- [x] **1. Radar vivant** : les avions suivent leur arrivée et obéissent aux caps, niveaux, vitesses, directs et attentes.
- [x] **2. Première version jouable** : ILS et atterrissages, remises de gaz, séparation, altitudes minimales, score et bilan.
- [x] **Monde et radio** : États-Unis, Londres, Genève ; phraséologie réelle, voix des pilotes, ordres au micro.
- [x] **Prise en main** : tutoriel guidé du premier atterrissage, partie enregistrée et reprise.
- [ ] **3. Trafic complet** : départs, vent, turbulence de sillage, Nice en 22.
- [ ] **4. Immersion** : urgences, pilotes imparfaits.

## Débuter et reprendre

- **Tutoriel** : un seul avion à poser à Nice, en sept étapes. Le temps s'arrête quand il y a un ordre à donner, et le réglage à utiliser est encadré. Proposé à la première visite, puis dans **Aide**.
- **Sauvegarde** : la partie est enregistrée dans le navigateur à chaque tour de radar et à chaque ordre. Au retour, elle attend, arrêtée. Il y a une partie par aéroport, sens d'atterrissage et niveau : en changer ne fait rien perdre. Pour repartir de zéro : **Bilan → Nouvelle partie**. Effacer les données du site efface les parties.

## Règles

- Séparation : 3 NM ou 1000 ft ; 2,5 NM entre deux avions établis sur la même finale à moins de 10 NM du seuil. Deux finales parallèles sont indépendantes si leurs axes sont assez écartés : c'est le cas à Roissy, Londres, Atlanta et Los Angeles, pas à Toulouse ni à San Francisco.
- ILS : interception à 30° au plus, par en dessous du plan de descente, puis transfert à la tour avant 2 NM.
- Remise de gaz si l'avion est trop haut, trop rapide, mal aligné, sans la tour ou devant une piste occupée ; quelques imprévus à partir du niveau intermédiaire.
- Altitudes minimales de guidage : secteurs publiés par le SIA ou la FAA et, ailleurs, valeurs calculées depuis le relief (1000 ft au-dessus de l'obstacle, 2000 ft en montagne).

| Niveau | Arrivées par heure | Aides au départ | Pause |
|---|---|---|---|
| Découverte | 8 | alertes, conflits prévus, manœuvre conseillée, altitudes minimales, transfert automatique | oui, et ralenti |
| Intermédiaire | 15 | alertes, conflits prévus, altitudes minimales | oui |
| Avancé | 22 | alertes, altitudes minimales | oui |
| Expert | 28 | aucune : la faute se voit seulement sur le radar | non |

Chaque aide se règle séparément dans « Assistance ». Les points du score sont dans `src/core/score.ts`.

## Lancer

Il faut Node 22.18 ou plus récent.

```sh
npm install
npm run dev      # serveur de développement
npm test         # tests
npm run build    # site statique dans dist/
```

## Commandes

`indicatif instruction…`, par exemple `AFR1234 C180 D4000 V210`. Le numéro de vol suffit, et l'indicatif est inutile si l'avion est déjà choisi.

| Commande | Effet |
|---|---|
| `C180`, `CG180`, `CD180` | Cap magnétique 180, au plus court, par la gauche, par la droite |
| `D4000`, `M9000`, `F80` | Descendre, monter, rejoindre un niveau |
| `V210`, `VL` | Vitesse imposée, vitesse libre |
| `DCT MUS`, `ATT MUS` | Direct vers un point, attente sur un point |
| `R` | Reprendre l'arrivée |
| `ILS`, `ILS 26L` | Autoriser l'approche, sur l'axe le plus proche ou une piste précise |
| `TWR` | Transférer à la tour un avion établi |

On peut aussi tirer depuis un avion sur la carte pour lui donner un cap. `Espace` met en pause, `Échap` désélectionne.

## Radio et voix

Le bouton **Radio** règle la langue de la fréquence, la voix et le micro. Tout est désactivé au départ.

- **Phraséologie** : en France et à Genève, les équipages francophones parlent français et les autres anglais ; ailleurs, tout est en anglais. Les tournures suivent le pays : « descendez 4000 pieds, QNH 1013 », « descend to altitude 4000 feet », « descend and maintain 4,000 ». Un réglage met tout en français.
- **Écouter** (synthèse vocale) : tous les navigateurs récents, avec les voix installées sur l'appareil. Une voix par avion, si le système en propose plusieurs.
- **Parler** (reconnaissance vocale) : Chrome, Edge et Safari ; pas Firefox. Maintenir « Parler » ou `Ctrl` droit, et relâcher à la fin de la phrase, en français ou en anglais : « Air France 1234, tournez à gauche cap 210, descendez 4000 pieds ». L'ordre part aussitôt ; le collationnement du pilote montre ce qui a été compris.
- **Vie privée** : le site n'enregistre rien, mais le navigateur peut envoyer l'audio à son éditeur pour le transcrire.

## Organisation

- `src/core/` : le moteur, sans aucune dépendance au navigateur. Pas de temps fixe et hasard à graine : même graine, même partie.
- `src/core/phraseology.ts` : ce que disent contrôleur et pilotes ; `speech.ts` : de la phrase entendue à la commande.
- `src/core/snapshot.ts` : l'état complet d'une partie, à enregistrer ; `tutorial.ts` : l'étape du tutoriel, déduite de la situation de l'avion. Si le contenu d'une partie change de forme, augmenter `SNAPSHOT_VERSION` : les anciennes sauvegardes sont alors ignorées.
- `src/ui/`, `src/main.ts` : l'affichage radar (Canvas 2D), le panneau et la voix.
- `src/data/` : fichiers **générés**, trois par aéroport (données, fond de carte, altitudes minimales). Les deux derniers se chargent quand on choisit le terrain.
- `tools/` : `npm run data` reconstruit `src/data/` depuis les sources (`npm run data -- KJFK` pour un seul aéroport ; demande `unzip`). `tools/sources/` contient un lecteur par source : SIA, FAA, données ouvertes. `node tools/extract-mva.mjs` relit d'abord les cartes d'altitudes minimales, si elles ont changé (demande `poppler-utils`).

### Ajouter un aéroport

1. Le décrire dans `tools/airports.mjs`, avec sa source.
   - `faa` (États-Unis) : choisir les arrivées et la carte MVA, le reste est lu dans les fichiers de la FAA.
   - `sia` (France) : recopier aussi les tableaux « DATA STAR » de l'AIP dans `tools/routes/<OACI>.json`, et ajouter sa carte AMG ou MVA dans `tools/extract-mva.mjs`, à lancer d'abord.
   - `open` (ailleurs) : pistes et balises d'OurAirports, arrivées simplifiées tracées entre de vrais points.
2. Lancer `npm run data -- <OACI>`.
3. L'ajouter à la liste de `src/data/index.ts` et lui donner un trafic dans `src/core/fleet.ts`.

Les tests comparent chaque segment d'arrivée au cap et à la distance publiés, et mènent un avion de chaque arrivée jusqu'à la piste.

## Publication sur GitHub Pages

`.github/workflows/pages.yml` teste, construit et publie à chaque modification de `main`. À faire une seule fois : rendre le dépôt public, puis choisir **Settings → Pages → Source : GitHub Actions**. Avec « Deploy from a branch », GitHub publie le code source brut et la page reste blanche. Tant que le dépôt est privé, la publication est ignorée.

## Sources

- France : [Service de l'information aéronautique](https://www.sia.aviation-civile.gouv.fr), AIP France, cycle du 24 décembre 2026.
- États-Unis : FAA, [CIFP](https://www.faa.gov/air_traffic/flight_info/aeronav/digital_products/cifp/) et [Minimum Vectoring Altitude Charts](https://www.faa.gov/air_traffic/flight_info/aeronav/digital_products/mva_mia/), domaine public.
- Londres, Genève et noms des balises : [OurAirports](https://ourairports.com/data/), domaine public.
- Phraséologie : manuel de phraséologie de la DSNA (publié par le SIA), CAP 413 (Royaume-Uni), [FAA JO 7110.65](https://www.faa.gov/air_traffic/publications/atpubs/atc_html/).
- Cours d'eau et lacs : IGN, BD CARTO ; [Natural Earth](https://www.naturalearthdata.com), domaine public.
- Relief et trait de côte : [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Mapzen), à partir de SRTM, GMTED2010, ETOPO1 et EU-DEM (données Copernicus).
- Police : [B612](https://github.com/polarsys/b612), conçue pour les cockpits Airbus, licence OFL.
