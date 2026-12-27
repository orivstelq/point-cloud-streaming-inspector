# Engineering references and gaps

The comparison covers capabilities documented upstream and the code at d02943d. No third-party renderer was benchmarked.

| Reference | Verified behavior | Gap or decision |
| --- | --- | --- |
| [Potree visibility traversal](https://github.com/potree/potree/blob/develop/src/Potree_update_visibility.js) | Visibility and point budgets constrain octree traversal. | Keep our byte admissions, show priority and actual exclusion alongside bounds. |
| [CesiumJS tileset](https://cesium.com/learn/cesiumjs/ref-doc/Cesium3DTileset.html) and [3D Tiles](https://docs.ogc.org/cs/22-025r4/22-025r4.html) | Screen-space error controls traversal. Tiles can add or replace. | Retain projected spacing and additive COPC ancestors. Avoid cache churn and explain saturation. |
| [CloudCompare picking](https://www.cloudcompare.org/doc/wiki/index.php/Point_picking) | Point labels and two-point distances | Chunk selection alone cannot answer a point query. Resolve a visible sample to its original record. |
| [Foxglove 3D](https://docs.foxglove.dev/docs/visualization/panels/3d) | Field coloring and snapping measurement endpoints | Add class and intensity views, point-linked measurements and a compact inspector. |
| [PDAL COPC reader](https://pdal.io/en/stable/stages/readers.copc.html) | Bounds and resolution constrain reads. | Distinguish visual slicing from spatial query pushdown. |
| [COPC 1.0](https://copc.io/) and [LAS 1.4 R15](https://www.asprs.org/wp-content/uploads/2021/04/LAS_latest.pdf) | Paged octree, record formats 6–8, scaled integer coordinates and WKT | Validate more directory fields, preserve attributes and expose units. Extend sample-only HTTP ranges to validated remote reads. |
| [laz-perf](https://github.com/hobuinc/laz-perf) | C++ codec with JavaScript and WASM support | Keep isolated serial decoding. Eliminate the low-byte RGB second decode. |

Priority starts with bounded reads and exact attributes, then lifecycle accounting and picking, then delivery and matched replay. The baseline already provides local slices, projected frustum selection, worker cancellation, trace export, replay and an offline comparator. Conversion, reprojection, globe terrain, multi-topic playback, editing and server-side processing stay outside this release.
