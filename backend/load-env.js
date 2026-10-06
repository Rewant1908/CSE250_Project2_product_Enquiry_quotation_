import { config } from 'dotenv';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const explicitNodeEnv = process.env.NODE_ENV;

config({ path: join(__dirname, '.env'), override: true });

// Preserve explicitly provided NODE_ENV (e.g. NODE_ENV=test in test runner or CI)
if (explicitNodeEnv) {
    process.env.NODE_ENV = explicitNodeEnv;
}
