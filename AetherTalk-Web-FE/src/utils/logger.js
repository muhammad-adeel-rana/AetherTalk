import { IS_DEV } from './config';

// Dev-only logging so payloads/IDs never leak to production consoles.
export const log = (...args) => { if (IS_DEV) console.log(...args); };
export const warn = (...args) => { if (IS_DEV) console.warn(...args); };
export const error = (...args) => console.error(...args);
