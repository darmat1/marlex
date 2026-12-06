// MCP server for the members' own agents (Claude, ChatGPT): posts, covers and publishing over OAuth.
// Deployed with verify_jwt = false: access is a better-auth OAuth access token (ADR-013).
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { authenticate, resourceMetadata, type Caller } from '../_shared/posts/mcp-auth.ts';
import * as tools from '../_shared/posts/mcp.ts';

const postId = z.uuid().describe('Post id from find_posts or get_post');
const { run } = tools;

function server(c: Caller): McpServer {
  const s = new McpServer({ name: 'marlex-posts', version: '1.0.0' });
  s.registerTool(
    'house_style',
    {
      title: 'House style',
      description:
        "Returns this member's rules for writing posts, fact-checking and covers, and the answer format for save_post. Call it before writing, editing or fact-checking a post.",
      annotations: { readOnlyHint: true },
    },
    () => run(() => tools.houseStyle(c)),
  );
  s.registerTool(
    'find_posts',
    {
      title: 'Find posts',
      description:
        'Searches the posts the member can see (her own and those shared in her Telegram groups) by words in the text or the request, across all versions, and returns the latest version of each. Use it whenever the member mentions a post written earlier, e.g. "the post about Microsoft".',
      inputSchema: z.object({
        query: z.string().max(200).optional().describe('Words to look for; omit to list the latest posts'),
        status: z.enum(['draft', 'published', 'all']).optional(),
        limit: z.number().int().min(1).max(30).optional(),
      }),
      annotations: { readOnlyHint: true },
    },
    (a) => run(() => tools.findPosts(c, a)),
  );
  s.registerTool(
    'get_post',
    {
      title: 'Get post',
      description:
        'Returns the latest version of a post: text, request, the «Проверка» notes, the fact-check report, cover link, status, channel link and the list of versions.',
      inputSchema: z.object({ id: postId }),
      annotations: { readOnlyHint: true },
    },
    (a) => run(() => tools.getPost(c, a)),
  );
  s.registerTool(
    'save_post',
    {
      title: 'Save post',
      description:
        'Saves post text you wrote. Without post_id it creates a private draft; with post_id it saves a new version of that post (cover and sharing carry over). Write the post first, then a line "---" and the «Проверка (не для публикации):» block; the server splits them. Sends nothing to Telegram.',
      inputSchema: z.object({
        text: z.string().min(1).max(6000),
        request: z.string().max(2000).optional().describe("The member's request, for a new draft"),
        post_id: postId.optional(),
      }),
    },
    (a) => run(() => tools.savePost(c, a)),
  );
  s.registerTool(
    'save_factcheck',
    {
      title: 'Save fact-check',
      description:
        'Saves your fact-check report for the latest version of a post. Check the facts with your own web search, following the fact-check rules from house_style.',
      inputSchema: z.object({ post_id: postId, report: z.string().min(1).max(8000) }),
    },
    (a) => run(() => tools.saveFactcheck(c, a)),
  );
  s.registerTool(
    'make_cover',
    {
      title: 'Make cover',
      description:
        "Draws a cover for the latest version of a post with the image model, on the author's OpenRouter key (about $0.15, up to a minute). Put the member's wishes for a redraw in wish. Returns the picture. Call only when the member asks for a cover.",
      inputSchema: z.object({ post_id: postId, wish: z.string().max(500).optional() }),
      annotations: { openWorldHint: true },
    },
    (a) => run(() => tools.makeCover(c, a)),
  );
  s.registerTool(
    'share_post',
    {
      title: 'Send to Telegram',
      description:
        'Sends the post through the Telegram bot. to="preview": to the member\'s own chat with the bot, exactly as the channel will show it. to="group": to the group the post belongs to (a new draft goes to the team group), which makes it visible to the members of that group. Only on the member\'s request.',
      inputSchema: z.object({ post_id: postId, to: z.enum(['preview', 'group']) }),
      annotations: { openWorldHint: true },
    },
    (a) => run(() => tools.sharePost(c, a)),
  );
  s.registerTool(
    'publish_post',
    {
      title: 'Publish to the channel',
      description:
        "Publishes the latest version of a post with its cover to the author's Telegram channel. Irreversible. Call only after the member saw the final text and cover and explicitly said to publish this post.",
      inputSchema: z.object({
        post_id: postId,
        confirm: z.literal(true).describe('true only after the member explicitly said to publish'),
      }),
      annotations: { destructiveHint: true, openWorldHint: true },
    },
    (a) => run(() => tools.publishPost(c, a)),
  );
  return s;
}

Deno.serve(async (req) => {
  if (new URL(req.url).pathname.endsWith('/.well-known/oauth-protected-resource')) return resourceMetadata();
  const caller = await authenticate(req);
  if (caller instanceof Response) return caller;
  // ponytail: a handler per request (stateless serving); pass authInfo to one shared handler if traffic grows.
  return createMcpHandler(() => server(caller)).fetch(req);
});
