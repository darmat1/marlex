// HTTP API of the post generator for the site. Deployed with verify_jwt = false: access is the better-auth session token.
import { app } from './app.ts';

Deno.serve(app.fetch);
