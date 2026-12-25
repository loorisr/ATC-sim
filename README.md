# ATC-sim

Simulateur de contrôle d'approche radar, en français, dans le navigateur. Trois aéroports réels : **Nice**, **Toulouse** et **Roissy**, avec leurs pistes, leurs points et leurs arrivées publiés.

> Jeu uniquement. Ne pas utiliser pour la navigation réelle.

## Où en est le projet

- [x] **1. Radar vivant** : les avions suivent leur arrivée et obéissent aux caps, niveaux, vitesses, directs et attentes.
- [ ] **2. Première version jouable** : ILS, alertes de séparation, altitudes de sécurité, score.
- [ ] **3. Trafic complet** : départs, vent, turbulence de sillage, Nice en 22.
- [ ] **4. Immersion** : voix des pilotes, urgences.

Les niveaux de difficulté ne règlent pour l'instant que la densité du trafic.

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

On peut aussi tirer depuis un avion sur la carte pour lui donner un cap. `Espace` met en pause, `Échap` désélectionne.

## Organisation

- `src/core/` : le moteur, sans aucune dépendance au navigateur. Pas de temps fixe et hasard à graine : même graine, même partie.
- `src/ui/`, `src/main.ts` : l'affichage radar (Canvas 2D) et le panneau.
- `src/data/` : fichiers **générés**, un par aéroport et un par fond de carte.
- `tools/` : `npm run data` reconstruit `src/data/` depuis les sources.

### Ajouter un aéroport

1. Recopier les tableaux « DATA STAR » de l'AIP dans `tools/routes/<OACI>.json`.
2. Décrire l'aéroport dans `tools/airports.mjs`.
3. Lancer `npm run data`, puis l'importer dans `src/data/index.ts` et lui donner un trafic dans `src/core/fleet.ts`.

Les tests comparent chaque segment d'arrivée au cap et à la distance publiés.

## Publication sur GitHub Pages

`.github/workflows/pages.yml` teste, construit et publie à chaque modification de `main`. À faire une seule fois : rendre le dépôt public, puis choisir **Settings → Pages → Source : GitHub Actions**. Tant que le dépôt est privé, la publication est ignorée.

## Sources

- Pistes, points, arrivées, fréquences : [Service de l'information aéronautique](https://www.sia.aviation-civile.gouv.fr), AIP France, cycle du 24 décembre 2026.
- Cours d'eau : IGN, BD CARTO.
- Relief et trait de côte : [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Mapzen), à partir de SRTM, GMTED2010, ETOPO1 et EU-DEM (données Copernicus).
- Police : [B612](https://github.com/polarsys/b612), conçue pour les cockpits Airbus, licence OFL.
