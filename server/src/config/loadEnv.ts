// src/config/loadEnv.ts
//
// Loads server/.env into process.env for any process that imports this —
// the API server and every `npx tsx src/scripts/*.ts` maintenance script
// (config/firebase.ts and services/emailService.ts import it first thing).
// Scripts used to skip .env entirely, so the notification emails they
// trigger went to Brevo with an empty API key and failed with 401
// "authentication not found in headers" (System Health, Nov–Dec 2026).
//
// The path is resolved from this file, not the working directory, so it
// works whichever folder a script is run from. Variables already set win
// (dotenv never overrides), and on Cloud Run there is no .env file in the
// image (.dockerignore), so there the env/secrets of the revision are used.

import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const here = path.dirname(fileURLToPath(import.meta.url));
// src/config → server/.env, and dist/config → server/.env after a build.
dotenv.config({ path: path.resolve(here, '../../.env'), quiet: true });
