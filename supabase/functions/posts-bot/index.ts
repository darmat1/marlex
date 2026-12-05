// Telegram bot of the post generator. Deployed with verify_jwt = false: access is checked by the webhook secret.
import { handleBotRequest } from '../_shared/posts/bot.ts';

Deno.serve(handleBotRequest);
