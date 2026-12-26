// backend/services/units.js
// Warehouse stock (`thans`) is always in metres. Weaving orders may run in yards.
// Everything that crosses from an order into stock must go through these helpers.

export const METERS_PER_YARD = 0.9144;

const factor = (unit) => (unit === 'yard' ? METERS_PER_YARD : 1);
const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

export const lengthToMeters = (value, unit) => round2(Number(value) * factor(unit));
export const lengthFromMeters = (meters, unit) => round2(Number(meters) / factor(unit));
/** A price or cost per `unit`, restated per metre. Keeps null as null. */
export const rateToPerMeter = (rate, unit) =>
    rate === null || rate === undefined ? null : round2(Number(rate) / factor(unit));
/** SQL: `column` (in the unit held by `unitColumn`) as metres. */
export const sqlMeters = (column, unitColumn) =>
    `(${column} * CASE WHEN ${unitColumn} = 'yard' THEN ${METERS_PER_YARD} ELSE 1 END)`;
