/** Install scripts served as plain text. */
const INSTALL_SCRIPTS = new Set(['/install.sh', '/install.ps1']);

/** Docs pages that moved. A browser keeps the `#part` of the old address. */
const MOVED = new Map([['/docs/hosts', '/docs/agents']]);

/**
 * Serves the static Astro build and redirects www.getmental.dev to the
 * canonical apex https://getmental.dev. Preview on *.workers.dev is unchanged.
 * The install scripts go out as plain text.
 * @param {Request} request
 * @param {{ASSETS: {fetch: (input: Request) => Promise<Response>}}} env
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname === 'www.getmental.dev') {
      url.hostname = 'getmental.dev';
      url.protocol = 'https:';
      return Response.redirect(url.toString(), 301);
    }
    const moved = MOVED.get(url.pathname.replace(/\/$/, ''));
    if (moved) return Response.redirect(new URL(moved, url).toString(), 301);
    const response = await env.ASSETS.fetch(request);
    if (INSTALL_SCRIPTS.has(url.pathname) && response.ok) {
      // `irm | iex` and `curl | sh` need text; the asset store guesses a binary type for .ps1.
      const headers = new Headers(response.headers);
      headers.set('Content-Type', 'text/plain; charset=utf-8');
      headers.set('Cache-Control', 'public, max-age=300');
      return new Response(response.body, {status: response.status, headers});
    }
    return response;
  },
};
