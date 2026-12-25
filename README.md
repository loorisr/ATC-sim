# ATC-sim

Simulateur de contrôle d'approche radar, en français, dans le navigateur. Trois aéroports réels : **Nice**, **Toulouse** et **Roissy**, avec leurs pistes, leurs points et leurs arrivées publiés.

> Jeu uniquement. Ne pas utiliser pour la navigation réelle.

## Où en est le projet

- [x] **1. Radar vivant** : les avions suivent leur arrivée et obéissent aux caps, niveaux, vitesses, directs et attentes.
- [x] **2. Première version jouable** : ILS et atterrissages, remises de gaz, séparation, altitudes minimales, score et bilan.
- [ ] **3. Trafic complet** : départs, vent, turbulence de sillage, Nice en 22.
- [ ] **4. Immersion** : voix des pilotes, urgences.

## Règles

- Séparation : 3 NM ou 1000 ft ; 2,5 NM entre deux avions établis sur la même finale à moins de 10 NM du seuil. Les axes de Roissy sont indépendants, ceux de Toulouse non.
- ILS : interception à 30° au plus, par en dessous du plan de descente, puis transfert à la tour avant 2 NM.
- Remise de gaz si l'avion est trop haut, trop rapide, mal aligné, sans la tour ou devant une piste occupée ; quelques imprévus à partir du niveau intermédiaire.
- Altitudes minimales de guidage : secteurs publiés par le SIA et, au-delà, valeurs calculées depuis le relief.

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

## Organisation

- `src/core/` : le moteur, sans aucune dépendance au navigateur. Pas de temps fixe et hasard à graine : même graine, même partie.
- `src/ui/`, `src/main.ts` : l'affichage radar (Canvas 2D) et le panneau.
- `src/data/` : fichiers **générés**, trois par aéroport (données, fond de carte, altitudes minimales).
- `tools/` : `npm run data` reconstruit `src/data/` depuis les sources. `node tools/extract-mva.mjs` relit d'abord les cartes d'altitudes minimales, si elles ont changé (demande `poppler-utils`).

### Ajouter un aéroport

1. Recopier les tableaux « DATA STAR » de l'AIP dans `tools/routes/<OACI>.json`.
2. Décrire l'aéroport et ses remises de gaz dans `tools/airports.mjs`, sa carte AMG ou MVA dans `tools/extract-mva.mjs`.
3. Lancer `node tools/extract-mva.mjs` puis `npm run data`, puis l'importer dans `src/data/index.ts` et lui donner un trafic dans `src/core/fleet.ts`.

Les tests comparent chaque segment d'arrivée au cap et à la distance publiés.

## Publication sur GitHub Pages

`.github/workflows/pages.yml` teste, construit et publie à chaque modification de `main`. À faire une seule fois : rendre le dépôt public, puis choisir **Settings → Pages → Source : GitHub Actions**. Avec « Deploy from a branch », GitHub publie le code source brut et la page reste blanche. Tant que le dépôt est privé, la publication est ignorée.

## Sources

- Pistes, points, arrivées, fréquences, ILS, remises de gaz, altitudes minimales : [Service de l'information aéronautique](https://www.sia.aviation-civile.gouv.fr), AIP France, cycle du 24 décembre 2026.
- Cours d'eau : IGN, BD CARTO.
- Relief et trait de côte : [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Mapzen), à partir de SRTM, GMTED2010, ETOPO1 et EU-DEM (données Copernicus).
- Police : [B612](https://github.com/polarsys/b612), conçue pour les cockpits Airbus, licence OFL.
