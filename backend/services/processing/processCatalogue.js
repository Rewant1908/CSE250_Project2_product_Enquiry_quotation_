// backend/services/processing/processCatalogue.js
// The full list of textile manufacturing processes, in production order.
//
// engine: 'weaving' → /api/weaving, 'lot' → the shared fabric-in/fabric-out lot engine,
//         null      → not built yet. These need a different material model (fibre → yarn,
//                     yarn → knit fabric, fabric → pieces), so they are listed but not offered.

const lot = (code, name, prefix, finish, flow, extra = {}) =>
    Object.freeze({ code, name, prefix, finish, flow, engine: 'lot', ...extra });

export const PROCESSES = Object.freeze([
    Object.freeze({ code: 'spinning', name: 'Spinning', flow: 'Fibre → Yarn', engine: null }),
    Object.freeze({ code: 'weaving', name: 'Weaving', flow: 'Yarn → Grey fabric', engine: 'weaving' }),
    Object.freeze({ code: 'knitting', name: 'Knitting', flow: 'Yarn → Knit fabric', engine: null }),
    lot('bleaching', 'Bleaching & Pre-treatment', 'BLC', 'Bleached', 'Grey → Ready for dyeing'),
    lot('dyeing', 'Dyeing', 'DYE', 'Dyed', 'Fabric → Dyed fabric', { requires: 'color' }),
    lot('printing', 'Printing', 'PRT', 'Printed', 'Fabric → Printed fabric', { requires: 'design' }),
    lot('finishing', 'Finishing', 'FIN', 'Finished', 'Fabric → Finished fabric'),
    lot('washing', 'Washing', 'WSH', 'Washed', 'Fabric → Washed fabric'),
    lot('coating', 'Coating & Lamination', 'COT', 'Coated', 'Fabric → Coated fabric'),
    lot('embroidery', 'Embroidery', 'EMB', 'Embroidered', 'Fabric → Embroidered fabric', { requires: 'design' }),
    Object.freeze({ code: 'garmenting', name: 'Garmenting', flow: 'Fabric → Pieces', engine: null }),
]);

export const LOT_PROCESSES = new Map(PROCESSES.filter((p) => p.engine === 'lot').map((p) => [p.code, p]));
