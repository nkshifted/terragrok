# Regional trees: design

Bead terragrok-7di. Status: approved 2026-12-25. It builds on [the natural regions](2026-12-25-natural-regions-design.md),
whose files are live: no download, bake or upload, only a site deploy.

## Why

The regions put the right sort of land in each place, but all warm open country has the same acacias and
all woods the same round trees. A gum tree, a baobab or a longleaf pine tells you where you are.

## Seven looks

| Look | Where | What one sees |
|---|---|---|
| Eucalypt Forest | Southeast Australia, Tasmania, the far southwest | Tall pale trunks, high thin grey-green crowns, ferns |
| Eucalypt Woodland | Australia's northern savannas, Murray-Darling, mallee | The same trees far apart in dry gold grass |
| Baobab Savanna | Western Madagascar, the Sahel's south, Zambezi and Limpopo lowlands | A few huge baobabs among acacias, more of them in Madagascar |
| Pine Savanna | Florida, the US southeast's coast, Caribbean pinelands | Tall bare-stemmed pines, wide apart in bright grass |
| Mountain Pine Forest | Mexico's sierras, Himalayan foothills, Luzon | The same pines closer together, with broadleaf trees |
| Cloud Forest | The Andes' slopes, Central America, the mountains of Africa, Borneo and New Guinea | Low crooked mossy trees and tree ferns |
| Monsoon Forest | India, Myanmar, Thailand, Indochina | Teak and bamboo over tawny ground |

New trees: eucalyptus, baobab, longleaf pine, cloud tree, tree fern, teak; bamboo is a low plant. All are
made in code, as the others are.

- Cloud forest has only the cool upper slopes, under 18 °C; the warm lower ones stay jungle. Other moist
  forests of the tropics that are as cool are cloud forest too, or temperate woods would stand beside it,
  unless they have a rule of their own. No mist.
- That rule ends at the tropic, which must not show as a line. So the regions with cool land on both sides
  of it have rules of their own: cloud forest, or in Yunnan and south China broadleaf forest. The south China region
  is jungle from 24 °C, for it has Hainan's lowlands too.
- Tasmania's rainforest is gum forest under 1400 mm of rain a year; Africa's baobab savanna is desert under 150 mm.
- Monsoon forest turns to thorn savanna under 800 mm of rain a year.
- Madagascar's baobabs have a code of their own under the same name, because a look has one list of trees.
- Australia's deserts, mulga, Mitchell grass and Queensland rainforest stay as they are.

## Approaches

- **New shapes and looks** (chosen).
- Today's trees in other colours: cheaper, but these trees are known by their shapes.
- Downloaded models: finer, but at odds with the faceted style, and more to load.

## Limits and judging

As many trees to a tile as now, and no drop in frame rate. The user sees a sheet of pictures before a merge.

## Steps

1. Shapes and clumps in `treeKinds.js`, under the rules of `treeKinds.test.mjs`.
2. Codes 15 to 22 in `climateLooks.js`, their rows in `landLooks.js`; the shaders' table goes from 16 columns to 32.
3. Region rules in `regionLooks.js`, and the test places that change.
4. Visit each look on foot and from above; tune; measure frames before and after; review; sheet.
